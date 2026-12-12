import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'

vi.mock('@/lib/apiBase', () => ({
  internalFetch: vi.fn(),
  setInternalCsrfToken: vi.fn(),
  API_URL: '',
}))

import PaneLens from '../PaneLens.vue'
import LensHeader from '../LensHeader.vue'
import LayerBrowser from '../LayerBrowser.vue'
import SaveAsSetControl from '../SaveAsSetControl.vue'
import SaveAsIndexControl from '../SaveAsIndexControl.vue'
import { useMapState, type MapState } from '@/composables/useMapState'
import { featureLayersFrom, registerInternalLayers, unregisterInternalLayers, type InternalLayerManifestEntry } from '@/lib/internalLayers'
import { PUBLIC_MAP_ROWS } from '@/lib/layerBrowser'
import { LAYER_REGISTRY } from '@/config/layerRegistry'

/**
 * MW-4. The pane's own Lens: what this map is showing, and what else the
 * library could draw on it.
 *
 * The defect it answers is the one Nick saw on `/library/data-centers…`: the
 * public map's Lens decides its headline from SCORED COUNTY LAYERS, so a view
 * whose entire subject was a point layer announced "SHOWING BLO LIVABILITY
 * INDEX" — the index being, at that moment, the only thing the panel could
 * see. Here the drawn layers are named first and the index is named only when
 * the index is on.
 *
 * Nothing internal is written down in this component (the bundle-leak gate
 * forbids it), so every layer name in these tests comes from a manifest the
 * map was handed — which is also how the real one gets them.
 */

const ENTRY: InternalLayerManifestEntry = {
  id: 'internal-sites',
  slug: 'sites',
  name: 'Redevelopment sites',
  geometry: 'point',
  dataType: 'count',
  unit: '',
  direction: 'higher_better',
  range: null,
  description: 'Candidate sites',
  source: 'BLO',
  year: 2026,
  file: 'sites.csv',
  color: '#ff6b1c',
  popupFields: ['address'],
  bbox: null,
  updatedAt: null,
  // DP-C1: what the server now says every held layer is ABOUT.
  topic: 'places',
}

const LINES: InternalLayerManifestEntry = {
  ...ENTRY,
  id: 'internal-transmission',
  slug: 'transmission',
  name: 'Transmission lines',
  geometry: 'line',
  color: '#2b6cb0',
  topic: 'network',
}

const COUNTY: InternalLayerManifestEntry = {
  ...ENTRY,
  id: 'internal-target',
  slug: 'target',
  name: 'Target index',
  geometry: 'county',
  dataType: 'index',
  range: { min: 0, max: 100 },
  file: null,
  color: null,
  topic: 'land',
}

/** Every topic group open, so a spec can see the rows. The browser opens
 *  collapsed on purpose — that is DP-C2 — so this is the reader's first
 *  press, once per heading. */
async function openAllGroups(w: ReturnType<typeof mount>): Promise<void> {
  for (const head of w.findAll('[data-testid="layer-browser-group"]')) {
    if (head.attributes('aria-expanded') === 'false') await head.trigger('click')
  }
}

/** The names the browser is listing, in the order it lists them. */
function browsedNames(w: ReturnType<typeof mount>): string[] {
  return w.findAll('.layer-row-name').map(el => el.text())
}

const groupLabels = (w: ReturnType<typeof mount>) => w.findAll('.lb-group-name').map(el => el.text())

let state: MapState

beforeEach(() => {
  state = useMapState()
  // DP-C2: the browser remembers which groups a reader opened, per surface
  // and per session — and a test is a session.
  window.sessionStorage.clear()
})

afterEach(() => {
  // Nothing internal may outlive the session, and a session here is a test.
  unregisterInternalLayers()
})

/** Put a manifest into this map's state, the way `loadInternalLayers` does. */
function withManifest(entries: InternalLayerManifestEntry[]): void {
  // Both converters `loadInternalLayers` uses, so every field a row reads —
  // the dates, the slug behind About/Data, DW-1's `parent`/`origin` — is the
  // one the app would have. A hand-rolled definition is how this spec came to
  // cover a list that showed no dates at all.
  state.layers.pointDefinitions.value = featureLayersFrom(entries)
  // `registerInternalLayers` and not `toLayerDefinition` over a filter of its
  // own: it is the function `loadInternalLayers` calls, so it draws the same
  // shaded/drawn split the app does (a state layer with a `valueKey` is a
  // definition — Nick, 2026-12-08) AND puts the definitions in the registry,
  // which is where `LensLegend` reads a layer's name and gradient from.
  state.layers.internalDefinitions.value = registerInternalLayers(entries, state.instanceId)
}

function lens(extra: Record<string, unknown> = {}) {
  return mount(PaneLens, { props: { layers: state.layers, query: state.query, ...extra } })
}

/**
 * DW-5: the headline is `LensHeader` — the public map's own — fed from this
 * pane's state, so these read its two states rather than a `<p>` of the
 * pane's own: `showing` is the resting line, `descriptor` the running query's
 * short label with the drawn layers under it.
 */
function showing(w: ReturnType<typeof lens>): string {
  return w.get('[data-testid="pane-lens-headline"] .lens-hd-default').text()
}

describe('PaneLens — what is on this map (MW-4)', () => {
  it('names the drawn layers, not the choropleth that is not there', async () => {
    withManifest([ENTRY])
    state.query.applyBare({ points: ['internal-sites'] })
    const w = lens()
    await nextTick()

    expect(showing(w)).toBe('Redevelopment sites')
    // The whole point: no index in the line, because no index on the map.
    expect(w.get('[data-testid="pane-lens-headline"]').text()).not.toContain('BLO Livability Index')
  })

  it('names the index only when the index is drawn', async () => {
    withManifest([ENTRY])
    state.query.applyBare({ points: ['internal-sites'] })
    const w = lens()
    await nextTick()
    expect(w.get('[data-testid="pane-lens-headline"]').text()).not.toContain('BLO Livability Index')

    state.toggleDemographicLayer('combined_scores_v2')
    await nextTick()
    expect(showing(w)).toBe('Redevelopment sites · BLO Livability Index')
  })

  /**
   * DW-5: a scored county layer IS a query, so the shared header swaps to its
   * two-row layout — the query's short label, the drawn layers named under it
   * (MW-4's `lens-drawn`, which exists because a drawn layer takes part in no
   * query and was the one thing the header never mentioned). The pane reads
   * like the public map because it is the public map's header.
   */
  it('names the running query, with the drawn layers under it', async () => {
    withManifest([ENTRY, LINES, COUNTY])
    state.query.applyBare({ points: ['internal-sites', 'internal-transmission'] })
    state.toggleInternalLayer('internal-target')
    await nextTick()
    const w = lens()
    await nextTick()

    const header = w.get('[data-testid="pane-lens-headline"]')
    // The library's own name for the layer, from the manifest this map holds
    // — the shared registry has not been handed it (P6-10).
    expect(header.get('.lens-hd-descriptor').attributes('title')).toBe('Target index')
    expect(header.get('[data-testid="lens-drawn"]').text()).toBe(
      'Redevelopment sites · Transmission lines',
    )
  })

  it('says so when nothing is drawn, rather than naming what it would draw', async () => {
    withManifest([ENTRY])
    state.query.applyBare({ points: [] })
    const w = lens()
    await nextTick()
    // "SHOWING nothing yet" — never the layer it WOULD have drawn, which is
    // the whole of MW-4 and the reason the pane passes its own
    // `defaultLayerName` rather than the public map's constant.
    expect(showing(w)).toBe('nothing yet')
    expect(w.get('[data-testid="pane-lens-headline"]').text()).toContain('Showing')
  })

  it('gives a drawn layer its own colour and its own count', async () => {
    withManifest([ENTRY])
    state.query.applyBare({ points: ['internal-sites'] })
    state.layers.pointData.value = {
      'internal-sites': {
        id: 'internal-sites', slug: 'sites', geometry: 'point', type: 'FeatureCollection',
        count: 1_284, skipped: 0, bbox: null, features: [],
      },
    }
    const w = lens()
    await nextTick()

    const row = w.get('[data-testid="pane-lens-drawn-row"]')
    expect(row.text()).toContain('Redevelopment sites')
    // Counted in the noun it counted: "1,284 points", never "1,284 lines".
    expect(w.get('[data-testid="pane-lens-count"]').text()).toBe('1,284 points')
    expect(w.get('[data-testid="pane-lens-swatch"]').attributes('style')).toContain(
      'rgb(255, 107, 28)',
    )
  })

  it('counts lines as lines', async () => {
    withManifest([LINES])
    state.query.applyBare({ points: ['internal-transmission'] })
    state.layers.pointData.value = {
      'internal-transmission': {
        id: 'internal-transmission', slug: 'transmission', geometry: 'line', type: 'FeatureCollection',
        count: 1, skipped: 0, bbox: null, features: [],
      },
    }
    const w = lens()
    await nextTick()
    expect(w.get('[data-testid="pane-lens-count"]').text()).toBe('1 line')
  })

  it('names a drawn layer before its features have landed, without a count', async () => {
    withManifest([ENTRY])
    state.query.applyBare({ points: ['internal-sites'] })
    const w = lens()
    await nextTick()
    expect(w.get('[data-testid="pane-lens-drawn-row"]').text()).toContain('Redevelopment sites')
    expect(w.find('[data-testid="pane-lens-count"]').exists()).toBe(false)
  })

  /**
   * DW-8: "Data from 2026" beside the layer's name and its count. The drawn
   * rows are the pane's legend for a point layer — there is no gradient to
   * read — so they are where a drawn layer's vintage belongs, in the full
   * sentence this row has room for.
   */
  it('says when a drawn layer\'s data is from, beside its count', async () => {
    withManifest([ENTRY])
    state.query.applyBare({ points: ['internal-sites'] })
    state.layers.pointData.value = {
      'internal-sites': {
        id: 'internal-sites', slug: 'sites', geometry: 'point', type: 'FeatureCollection',
        count: 12, skipped: 0, bbox: null, features: [],
      },
    }
    const w = lens()
    await nextTick()

    const row = w.get('[data-testid="pane-lens-drawn-row"]')
    expect(w.get('[data-testid="pane-lens-when"]').text()).toBe('Data from 2026')
    expect(row.text()).toContain('Redevelopment sites')
    expect(row.text()).toContain('12 points')
  })

  /** 12 of 14 layer-bearing manifests carry no date signal at all today, and
   *  an untagged layer is not a defect (P6-19) — it is a row with no date. */
  it('leaves the date off a drawn layer whose manifest declares none', async () => {
    withManifest([{ ...ENTRY, year: '' }])
    state.query.applyBare({ points: ['internal-sites'] })
    const w = lens()
    await nextTick()
    expect(w.find('[data-testid="pane-lens-when"]').exists()).toBe(false)
    expect(w.get('[data-testid="pane-lens-drawn-row"]').text()).toContain('Redevelopment sites')
  })

  it('reads the gradient through the map\'s own legend when something is scored', async () => {
    const w = lens()
    await nextTick()
    // The public default: the index is on, so there is a choropleth to read.
    expect(w.find('[data-testid="pane-lens-legend"]').exists()).toBe(true)

    state.query.applyBare({ points: [] })
    await nextTick()
    // And no empty legend over a basemap with nothing on it.
    expect(w.find('[data-testid="pane-lens-legend"]').exists()).toBe(false)
  })
})

describe('PaneLens — the layers it could draw (MW-4)', () => {
  it('keeps the list behind a disclosure, so the panel starts the size of its answer', async () => {
    withManifest([ENTRY])
    const w = lens()
    expect(w.get('[data-testid="pane-lens-layers-toggle"]').text()).toBe('Show layers')
    await nextTick()
    expect(w.find('[data-testid="pane-lens-layers"]').exists()).toBe(false)

    await w.get('[data-testid="pane-lens-layers-toggle"]').trigger('click')
    expect(w.get('[data-testid="pane-lens-layers-toggle"]').text()).toBe('Hide layers')
    expect(w.find('[data-testid="pane-lens-layers"]').exists()).toBe(true)
    expect(w.get('[data-testid="pane-lens-layers-toggle"]').attributes('aria-expanded')).toBe('true')
  })

  it('lists the library\'s drawable layers from the manifest, never from a list in here', async () => {
    withManifest([ENTRY, LINES, COUNTY])
    const w = lens()
    await w.get('[data-testid="pane-lens-layers-toggle"]').trigger('click')

    const browser = w.findComponent(LayerBrowser)
    expect(browser.props('layers').map((l: { row: { id: string } }) => l.row.id)).toEqual([
      // County layers score; the drawn geometries follow; then the public
      // map's own, which the taxonomy files beside them.
      'internal-target',
      'internal-sites',
      'internal-transmission',
      ...PUBLIC_MAP_ROWS.map(r => r.id),
    ])
  })

  /**
   * DP-C3: one browser where "The library" and a collapsed "Public layers"
   * used to be two panels. A public layer is a row inside its own topic
   * group, so a reader asking what we have on People gets one answer.
   */
  it('is one browser by subject, with the public layers inside their topic groups', async () => {
    withManifest([ENTRY, LINES, COUNTY])
    const w = lens()
    await w.get('[data-testid="pane-lens-layers-toggle"]').trigger('click')

    expect(w.findAllComponents(LayerBrowser)).toHaveLength(1)
    expect(w.text()).not.toContain('The library')
    expect(w.find('[data-testid="pane-lens-public-toggle"]').exists()).toBe(false)

    // The library's own subjects and the public map's, under one set of
    // headings in taxonomy order.
    expect(groupLabels(w)).toEqual([
      'People',
      'Jobs and income',
      'Housing',
      'Equity',
      'Getting to work',
      'Health',
      'Land',
      'Places',
      'Network',
    ])

    // And the toggle that narrows to the public map's fifteen, rather than a
    // list of its own.
    await w.get('[data-testid="layer-browser-public"]').trigger('click')
    expect(groupLabels(w)).toEqual([
      'People',
      'Jobs and income',
      'Housing',
      'Equity',
      'Getting to work',
      'Health',
    ])
  })

  it('nests a dataset\'s measure in the library list, collapsed until its disclosure is pressed', async () => {
    const MEASURE: InternalLayerManifestEntry = {
      ...COUNTY,
      id: 'internal-target~label',
      slug: 'target~label',
      name: 'Label measure',
      parent: 'internal-target',
      origin: 'dataset',
    }
    withManifest([COUNTY, MEASURE])
    const w = lens()
    await w.get('[data-testid="pane-lens-layers-toggle"]').trigger('click')
    // Land, because that is what the dataset says it is about.
    const land = w.findAll('[data-testid="layer-browser-group"]').find(h => h.text().includes('Land'))!
    await land.trigger('click')

    expect(w.findAll('[data-testid="layer-browser-row"]')).toHaveLength(1)
    expect(w.find('[data-testid="layer-browser-measure"]').exists()).toBe(false)
    const toggle = w.get('[data-testid="layer-browser-measures-internal-target"]')
    expect(toggle.text()).toBe('1 measure')

    await toggle.trigger('click')
    expect(w.get('[data-testid="layer-browser-measure"]').text()).toContain('Label measure')
  })

  it('names nothing of the library\'s to a session with no manifest', async () => {
    const w = lens()
    await w.get('[data-testid="pane-lens-layers-toggle"]').trigger('click')
    // No manifest, nothing of the library's to name — and emphatically not an
    // empty panel headed "The library", which would be an internal surface
    // drawn for somebody who has none.
    expect(w.text()).not.toContain('The library')
    await openAllGroups(w)
    // The taxonomy's order, not the config arrays' — so compared as a set.
    expect(browsedNames(w).sort()).toEqual(PUBLIC_MAP_ROWS.map(r => LAYER_REGISTRY[r.id].name).sort())

    // And no "Public map" chip, because here every layer is one.
    expect(w.find('[data-testid="layer-browser-public"]').exists()).toBe(false)
  })

  it('keeps every group collapsed until it is asked for, index excepted', async () => {
    withManifest([ENTRY])
    const w = lens()
    await w.get('[data-testid="pane-lens-layers-toggle"]').trigger('click')
    expect(browsedNames(w)).toEqual([])

    await openAllGroups(w)
    expect(browsedNames(w)).toContain('Percent Black')
    // The index has its own switch above: one control per decision.
    expect(w.find('[data-testid="layer-browser"] #combined_scores_v2').exists()).toBe(false)
    expect(w.find('[data-testid="pane-lens-index"]').exists()).toBe(true)
  })

  it('switches the index on and off, choropleth and all', async () => {
    withManifest([ENTRY])
    state.query.applyBare({ points: ['internal-sites'] })
    const w = lens()
    await w.get('[data-testid="pane-lens-layers-toggle"]').trigger('click')

    const box = w.get('[data-testid="pane-lens-index"]')
    expect((box.element as HTMLInputElement).checked).toBe(false)

    await box.trigger('change')
    expect(state.layers.demographic.value).toEqual(['combined_scores_v2'])
    // Both halves, or the canvas draws a choropleth with nothing in it (or
    // nothing at all while the selection says otherwise).
    expect(state.layers.diversityChoropleth.value).toBe(true)
    expect((w.get('[data-testid="pane-lens-index"]').element as HTMLInputElement).checked).toBe(true)

    await w.get('[data-testid="pane-lens-index"]').trigger('change')
    expect(state.layers.demographic.value).toEqual([])
    expect(state.layers.diversityChoropleth.value).toBe(false)
  })

  it('reports the index as off when it is selected but not drawn', async () => {
    // Reachable through the state's own refs, and the panel must agree with
    // the canvas rather than with the selection alone.
    state.layers.diversityChoropleth.value = false
    const w = lens()
    await w.get('[data-testid="pane-lens-layers-toggle"]').trigger('click')
    expect((w.get('[data-testid="pane-lens-index"]').element as HTMLInputElement).checked).toBe(false)
  })

  it('is a panel of Shows — the one Write is Save as working set (MW-5)', async () => {
    withManifest([ENTRY])
    const w = lens()
    await w.get('[data-testid="pane-lens-layers-toggle"]').trigger('click')
    for (const button of w.findAll('button')) {
      // SaveAsSetControl's own button is the deliberate exception — it
      // writes a working set, which is the whole reason MW-5 mounts it here.
      if ((button.attributes('data-testid') ?? '').startsWith('save-as-set')) continue
      // DP-C2: the browser's own chrome — a chip, a topic heading — is
      // neither a Show nor a Write. It narrows a list in place, which is
      // what a filter is, and it wears its own class to say so.
      if (button.classes().some(c => c === 'lb-chip' || c === 'lb-group-head')) continue
      expect(button.classes()).toContain('blo-act')
      expect(button.classes()).not.toContain('blo-act--write')
    }
    expect(w.get('[data-testid="save-as-set"]').classes()).toContain('blo-act--write')
  })

  it('offers neither Save view nor What is this? — a pane is not the public map', async () => {
    withManifest([ENTRY])
    const w = lens()
    await w.get('[data-testid="pane-lens-layers-toggle"]').trigger('click')
    expect(w.text()).not.toContain('Save view')
    expect(w.text()).not.toContain('What is this?')
    expect(w.find('[data-testid="lens-what-is-this"]').exists()).toBe(false)
  })

  /**
   * DW-5: the headline is the public map's `LensHeader`, mounted rather than
   * re-written — with the two controls a pane has no referent for turned off.
   * `Clear ×` is `Map.vue`'s nuclear reset (map, conversation and listings
   * at once) and the welcome overlay belongs to `/`.
   */
  it('borrows the public map\'s header, minus the two controls a pane cannot honour', async () => {
    withManifest([COUNTY])
    state.toggleInternalLayer('internal-target')
    const w = lens()
    await nextTick()

    const header = w.findComponent(LensHeader)
    expect(header.exists()).toBe(true)
    expect(header.props('canClear')).toBe(false)
    expect(header.props('canWhatIsThis')).toBe(false)
    // A query IS running, so this is the state that would have drawn them.
    expect(header.find('.lens-hd-descriptor').exists()).toBe(true)
    expect(w.find('.lens-hd-clear').exists()).toBe(false)
    expect(w.text()).not.toContain('Clear')
  })
})

/**
 * Shaded state maps (Nick, 2026-12-08).
 *
 * A shaded state layer is the county-layer treatment end to end: the headline
 * names it, `LensLegend` reads its gradient and its date, and the library list
 * offers it one checkbox with its measures nested under it. No copy in this
 * pane changed to make that true — which is the assertion.
 */
describe('PaneLens — a shaded state layer (2026-12-08)', () => {
  const SHADED: InternalLayerManifestEntry = {
    ...COUNTY,
    id: 'internal-supply-laws',
    slug: 'supply-laws',
    name: 'Projected homes',
    geometry: 'state',
    valueKey: 'homes',
    dataType: 'count',
    unit: 'homes per year',
    range: null,
    dates: { covers: '2023/2026' },
    popupFields: ['homes'],
  }

  it('is named by the headline and read by the legend, like a county layer', async () => {
    withManifest([SHADED])
    state.query.applyBare({ points: [] })
    const w = lens()
    await nextTick()
    expect(w.find('[data-testid="pane-lens-legend"]').exists()).toBe(false)

    state.toggleInternalLayer('internal-supply-laws')
    await nextTick()

    expect(showing(w)).toBe('Projected homes')
    const legend = w.get('[data-testid="pane-lens-legend"]')
    expect(legend.text()).toContain('Projected homes')
    // P7-10's line, from the layer's own `dates` block.
    expect(legend.get('[data-testid="legend-when"]').text()).toBe('Data from 2023–2026')
    expect(legend.text()).toContain('Lower')
    expect(legend.text()).toContain('Higher')
  })

  it('is one row in the library list, with its measures nested under it', async () => {
    const MEASURE: InternalLayerManifestEntry = {
      ...SHADED,
      id: 'internal-supply-laws~enacted',
      slug: 'supply-laws~enacted',
      name: 'Supply laws enacted',
      valueKey: 'enacted',
      parent: 'internal-supply-laws',
      origin: 'dataset',
      popupFields: [],
    }
    withManifest([SHADED, MEASURE, ENTRY])
    const w = lens()
    await w.get('[data-testid="pane-lens-layers-toggle"]').trigger('click')

    const browser = w.findComponent(LayerBrowser)
    // The shaded state layer and its measure are library layers; it is NOT
    // also an overlay, so the point layer is the only drawn one.
    expect(
      browser
        .props('layers')
        .map((l: { row: { id: string } }) => l.row.id)
        .filter((id: string) => id.startsWith('internal-')),
    ).toEqual(['internal-supply-laws', 'internal-supply-laws~enacted', 'internal-sites'])

    await openAllGroups(w)
    // DW-1's nesting: the measure is behind its dataset's disclosure.
    expect(w.text()).toContain('Projected homes')
    expect(w.text()).toContain('1 measure')
    expect(w.text()).not.toContain('Supply laws enacted')

    // And the row says which geography it draws on.
    expect(w.text()).toContain('state')
  })
})

describe('PaneLens — Save as working set lives here too (MW-5)', () => {
  it('mounts SaveAsSetControl at the bottom, over the same layers and query', async () => {
    const w = lens()
    await nextTick()
    const control = w.findComponent(SaveAsSetControl)
    expect(control.exists()).toBe(true)
    expect(control.props('layers')).toBe(state.layers)
    expect(control.props('query')).toBe(state.query)
  })

  it('forwards whatever focus it was given, and defaults to null', async () => {
    const withFocus = lens({ focus: { layerId: 'internal-sites', label: 'Old Rail Yard' } })
    await nextTick()
    expect(withFocus.findComponent(SaveAsSetControl).props('focus')).toEqual({
      layerId: 'internal-sites',
      label: 'Old Rail Yard',
    })

    const withoutFocus = lens()
    await nextTick()
    expect(withoutFocus.findComponent(SaveAsSetControl).props('focus')).toBeNull()
  })
})

/**
 * DP-D2 (review move 4): one verb for keeping a weighting, in both the places
 * a weighting is shown.
 *
 * The pane's Lens reads the same "What's in this score" breakdown the public
 * map's does, so it gets the same control under it — fed the pane's own
 * layers and query, which is what makes the index it saves the score this
 * map is painted with. The control's own states are pinned in
 * `SaveAsIndexControl.spec.ts`; what this spec owns is that the pane mounts
 * it over its own state rather than over a copy.
 */
describe('PaneLens — Save as an index (DP-D2)', () => {
  it('mounts the control under the legend, over the same layers and query', async () => {
    withManifest([COUNTY])
    state.layers.internal.value = ['internal-target']
    state.layers.demographic.value = ['pct_Black']
    const w = lens()
    await nextTick()

    const control = w.findComponent(SaveAsIndexControl)
    expect(control.exists()).toBe(true)
    expect(control.props('layers')).toBe(state.layers)
    expect(control.props('query')).toBe(state.query)
    // Two scored layers, so there is an index to keep — the control's own
    // gate reads this same query.
    expect(state.query.scoring.value).toHaveLength(2)
  })

  it('forwards the record the pane was opened on, so a set started here remembers it', async () => {
    const w = lens({ focus: { layerId: 'internal-sites', label: 'Old Rail Yard' } })
    await nextTick()
    expect(w.findComponent(SaveAsIndexControl).props('focus')).toEqual({
      layerId: 'internal-sites',
      label: 'Old Rail Yard',
    })
  })
})

/**
 * RU-3: the chip that says the map is showing one county's worth of a
 * national layer, and the way out of it.
 *
 * "Show them" is a filter applied from a hover, which is the kind of act a
 * reader forgets performing — so the narrowing is always SAID, beside the
 * legend, with its own clear.
 */
describe('PaneLens — the county a layer is narrowed to (RU-3)', () => {
  const COUNT: InternalLayerManifestEntry = {
    ...COUNTY,
    id: 'internal-sites~count',
    slug: 'sites~count',
    name: 'Sites per county',
    dataType: 'count',
    unit: 'sites',
    parent: 'internal-sites',
    origin: 'rollup',
  }

  it('says nothing at all until something is narrowed', () => {
    withManifest([ENTRY, COUNT])
    state.query.applyBare({ points: ['internal-sites'] })
    expect(lens().find('[data-testid="county-filter-chips"]').exists()).toBe(false)
  })

  it('names the layer and the county, and clears the narrowing', async () => {
    withManifest([ENTRY, COUNT])
    state.query.applyBare({ points: ['internal-sites'] })
    const w = lens()

    state.layers.showPointsInCounty('internal-sites', '13121')
    await nextTick()

    const chip = w.get('[data-testid="county-filter-chip"]')
    // The county's own name where the map knows it — the GEOID is a last
    // resort, not the thing a reader is shown.
    expect(chip.text()).toContain('Redevelopment sites in')
    expect(chip.text()).toContain('13121')
    expect(chip.get('[data-testid="county-filter-clear"]').attributes('aria-label')).toBe(
      'Show all of Redevelopment sites again',
    )

    await chip.get('[data-testid="county-filter-clear"]').trigger('click')

    expect(state.layers.pointCountyFilters.value).toEqual({})
    expect(w.find('[data-testid="county-filter-chip"]').exists()).toBe(false)
  })

  it('offers the switch on the drawn row, inside the pane’s own library list', async () => {
    withManifest([ENTRY, COUNT])
    state.query.applyBare({ points: [] })
    const w = lens()
    await w.get('[data-testid="pane-lens-layers-toggle"]').trigger('click')

    await openAllGroups(w)
    const rows = w.findAll('[data-testid="layer-browser-row"]')
    const drawn = rows.find(row => row.text().includes('Redevelopment sites'))!
    expect(drawn.get('[data-testid="layer-row-view-points"]').text()).toBe('Points')

    await drawn.get('[data-testid="layer-row-view-county"]').trigger('click')
    // Nothing was drawn, so the choice is remembered rather than applied —
    // and the checkbox opens it in that view.
    expect(state.layers.internal.value).toEqual([])
    await drawn.get('input[type="checkbox"]').setValue(true)
    expect(state.layers.internal.value).toEqual(['internal-sites~count'])
  })
})
