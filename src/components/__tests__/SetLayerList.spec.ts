import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount } from '@vue/test-utils'
import { useMapState } from '@/composables/useMapState'
import {
  clearInternalLayerCache,
  featureLayersFrom,
  toLayerDefinition,
  type InternalLayerManifestEntry,
} from '@/lib/internalLayers'
import SetLayerList from '../SetLayerList.vue'

/**
 * P9-2. Once a set's layers actually drew (P9-1, P9-1b), the map was
 * unreadable: two dense national line networks and thousands of clustered
 * points, with no way to say what any of them were or to turn one off.
 *
 * This is the public map's layer-by-layer display and toggling, scoped to the
 * one set — reusing the state and the toggle semantics rather than the public
 * panel's markup, which carries weights, filters and contamination with it.
 */

const COUNTY: InternalLayerManifestEntry = {
  id: 'internal-cejst', slug: 'cejst', name: 'Disadvantaged share (CEJST)',
  geometry: 'county', dataType: 'percentage', unit: '%', direction: 'lower_better',
  range: { min: 0, max: 100 }, description: '', source: '', year: 2022, file: null,
  color: null, popupFields: [], bbox: null, updatedAt: '2026-10-07T00:00:00.000Z',
}
const LINE: InternalLayerManifestEntry = {
  ...COUNTY, id: 'internal-transmission', slug: 'transmission',
  name: 'Transmission lines (345 kV+)', geometry: 'line', color: '#b45309',
}
const POINT: InternalLayerManifestEntry = {
  ...COUNTY, id: 'internal-plants', slug: 'plants',
  name: 'Power plants', geometry: 'point', color: '#dc2626',
}

// DW-1 fixtures: a measure of CEJST, and a working-set composite. Neither
// exists in the registry on its own — `listInternalLayers` always emits a
// measure beside its dataset's primary entry — but this list only ever
// reads the manifest it is handed, so the shapes are what matter.
const MEASURE: InternalLayerManifestEntry = {
  ...COUNTY, id: 'internal-cejst~pct_pop_climate', slug: 'cejst~pct_pop_climate',
  name: 'Climate change burden', parent: 'internal-cejst', origin: 'dataset',
}
const COMPOSITE: InternalLayerManifestEntry = {
  ...COUNTY, id: 'internal-efficacy~efficacy', slug: 'efficacy~efficacy',
  name: 'Political efficacy', origin: 'working-set',
}

beforeEach(() => clearInternalLayerCache())
afterEach(() => { vi.restoreAllMocks(); clearInternalLayerCache() })

/** The row's About/Data links are `RouterLink`s (a Go is a link, P9-13), and
 *  this spec mounts no router. */
const RouterLinkStub = { props: ['to'], template: '<a :href="to"><slot /></a>' }

/** Mount over a real map state with the manifest already registered. */
function mountList(ids: string[], manifest: InternalLayerManifestEntry[], extra: Record<string, unknown> = {}) {
  const state = useMapState()
  // The shapes the state exposes, built by the SAME two converters
  // `loadInternalLayers` uses — so a row here reads exactly what a row reads
  // in the app, dates and descriptions included (DW-5/DW-8). Hand-rolled
  // stand-ins were how this list came to be tested without any dates in it.
  ;(state.layers.pointDefinitions as { value: unknown }).value = featureLayersFrom(manifest)
  ;(state.layers.internalDefinitions as { value: unknown }).value = manifest
    .filter(e => e.geometry === 'county')
    .map(toLayerDefinition)
  const wrapper = mount(SetLayerList, {
    props: { layers: state.layers, ids, ...extra },
    global: { stubs: { RouterLink: RouterLinkStub } },
  })
  return { wrapper, state }
}

describe('SetLayerList (P9-2)', () => {
  it('names every layer the set holds, instead of a count', () => {
    const { wrapper } = mountList(
      ['internal-transmission', 'internal-plants', 'internal-cejst'],
      [LINE, POINT, COUNTY],
    )
    const text = wrapper.text()
    expect(text).toContain('Transmission lines (345 kV+)')
    expect(text).toContain('Power plants')
    expect(text).toContain('Disadvantaged share (CEJST)')
  })

  it('says what shape each one is, because that is why they look different', () => {
    const { wrapper } = mountList(['internal-transmission', 'internal-plants'], [LINE, POINT])
    const rows = wrapper.findAll('[data-testid="set-layer"]')
    expect(rows).toHaveLength(2)
    expect(rows[0].text()).toContain('line')
    expect(rows[1].text()).toContain('point')
  })

  it('carries each layer\'s own colour, so the list reads against the map', () => {
    const { wrapper } = mountList(['internal-transmission'], [LINE])
    const swatch = wrapper.get('[data-testid="layer-row-swatch"]')
    expect(swatch.attributes('style')).toContain('rgb(180, 83, 9)')
    // P7-3: and its shape, which the flat square this list used to draw for
    // everything could not say.
    expect(swatch.classes()).toContain('layer-row-swatch--line')
  })

  it('toggles a feature layer through the same state the public map uses', async () => {
    const { wrapper, state } = mountList(['internal-plants'], [POINT])
    expect(state.layers.points.value).not.toContain('internal-plants')

    await wrapper.get('[data-testid="set-layer"] input').setValue(true)

    expect(state.layers.points.value).toContain('internal-plants')
  })

  it('toggles a county layer down the internal path, not the feature path', async () => {
    const { wrapper, state } = mountList(['internal-cejst'], [COUNTY])
    await wrapper.get('[data-testid="set-layer"] input').setValue(true)

    expect(state.layers.internal.value).toContain('internal-cejst')
    expect(state.layers.points.value).not.toContain('internal-cejst')
  })

  /** A set may name a layer the library no longer has (P6-23's rule: a count
   *  may not disagree with the list it opens). Say so rather than drop it. */
  it('names a layer the manifest does not describe rather than hiding it', () => {
    const { wrapper } = mountList(['internal-transmission', 'internal-gone'], [LINE])
    expect(wrapper.text()).toContain('internal-gone')
    expect(wrapper.get('[data-testid="set-layer-missing"]').text()).toContain('not in the library')
  })
})

/**
 * DP-A3 — the five seconds this list spent lying.
 *
 * Found on the live set page: on every load the ON THIS MAP list rendered
 * `internal-broadband-county — not in the library any more` seven times for
 * about five seconds, then replaced all seven with the real rows. An id the
 * manifest has not described YET and an id the library has LOST are different
 * facts, and before `loading` they rendered identically — as the more
 * alarming of the two.
 */
describe('SetLayerList — waiting for the manifest (DP-A3)', () => {
  it('shows a loading state instead of raw ids and the lost sentence', () => {
    // What a cold pane has: the set's ids, and no manifest at all.
    const { wrapper } = mountList(['internal-transmission', 'internal-cejst'], [], { loading: true })
    expect(wrapper.get('[data-testid="set-layer-loading"]').text()).toBe('Loading layers…')
    expect(wrapper.findAll('[data-testid="set-layer-skeleton"]')).toHaveLength(2)
    expect(wrapper.find('[data-testid="set-layer-missing"]').exists()).toBe(false)
    // Never an id. A reader has no use for `internal-transmission`.
    expect(wrapper.text()).not.toContain('internal-transmission')
    expect(wrapper.text()).not.toContain('not in the library')
  })

  it('says it about the one id that IS lost, once the manifest has landed', () => {
    const { wrapper } = mountList(['internal-transmission', 'internal-gone'], [LINE], { loading: false })
    expect(wrapper.find('[data-testid="set-layer-loading"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="set-layer-missing"]').text()).toContain('not in the library')
  })

  it('still draws the rows it CAN place while one is pending', () => {
    // A public registry layer needs no manifest, so the panel is never wholly
    // blank because one internal id has not resolved.
    const { wrapper } = mountList(['pct_Black', 'internal-cejst'], [], { loading: true })
    expect(wrapper.text()).toContain('Loading layers…')
    expect(wrapper.findAll('[data-testid="set-layer-skeleton"]')).toHaveLength(1)
    // The registry layer's own row, with no swatch: a county layer is a ramp,
    // and the grey square it used to have was no colour on the map.
    expect(wrapper.findAll('[data-testid="layer-row"], .layer-row')).toHaveLength(1)
    expect(wrapper.find('[data-testid="layer-row-swatch"]').exists()).toBe(false)
  })

  it('says nothing at all once every row has a name', () => {
    const { wrapper } = mountList(['internal-transmission'], [LINE], { loading: true })
    // `loading` is still true — the manifest for THIS row arrived, so there
    // is nothing to wait for and nothing to say.
    expect(wrapper.find('[data-testid="set-layer-loading"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="set-layer-skeleton"]').exists()).toBe(false)
  })
})

describe('SetLayerList — grouped mode (DW-1)', () => {
  /** Nick's shape for the pane's library list: one row per dataset, its
   *  measures nested and collapsed beneath a disclosure. */
  it('nests a measure under its dataset, collapsed by default', () => {
    const { wrapper } = mountList(
      ['internal-cejst', 'internal-cejst~pct_pop_climate'],
      [COUNTY, MEASURE],
      { grouped: true },
    )
    const rows = wrapper.findAll('[data-testid="set-layer"]')
    expect(rows).toHaveLength(1)
    expect(rows[0].text()).toContain('Disadvantaged share (CEJST)')
    const toggle = wrapper.get('[data-testid="set-layer-measures-toggle"]')
    expect(toggle.text()).toBe('1 measure')
    expect(toggle.attributes('aria-expanded')).toBe('false')
    expect(wrapper.find('[data-testid="set-layer-measure-row"]').exists()).toBe(false)
  })

  it('opens on click, revealing the measure indented beneath its dataset', async () => {
    const { wrapper } = mountList(
      ['internal-cejst', 'internal-cejst~pct_pop_climate'],
      [COUNTY, MEASURE],
      { grouped: true },
    )
    await wrapper.get('[data-testid="set-layer-measures-toggle"]').trigger('click')

    expect(wrapper.get('[data-testid="set-layer-measures-toggle"]').attributes('aria-expanded')).toBe('true')
    const measureRow = wrapper.get('[data-testid="set-layer-measure-row"]')
    expect(measureRow.text()).toContain('Climate change burden')
    expect(measureRow.classes()).toContain('set-layer--measure')

    await wrapper.get('[data-testid="set-layer-measures-toggle"]').trigger('click')
    expect(wrapper.find('[data-testid="set-layer-measure-row"]').exists()).toBe(false)
  })

  it('toggling the disclosure never also toggles the dataset checkbox beside it', async () => {
    const { wrapper, state } = mountList(
      ['internal-cejst', 'internal-cejst~pct_pop_climate'],
      [COUNTY, MEASURE],
      { grouped: true },
    )
    await wrapper.get('[data-testid="set-layer-measures-toggle"]').trigger('click')
    expect(state.layers.internal.value).not.toContain('internal-cejst')
  })

  /** A measure that is already ON must stay visible the instant the panel
   *  renders — collapsing it would hide the one thing that says why the map
   *  looks the way it does. */
  it('keeps a dataset open on first render when one of its measures is already on', async () => {
    const state = useMapState()
    state.layers.internal.value = ['internal-cejst~pct_pop_climate']
    ;(state.layers.internalDefinitions as { value: unknown }).value = [COUNTY, MEASURE].map(e => ({
      id: e.id, name: e.name, unit: e.unit, range: e.range, parent: e.parent, origin: e.origin,
    }))
    const wrapper = mount(SetLayerList, {
      props: { layers: state.layers, ids: ['internal-cejst', 'internal-cejst~pct_pop_climate'], grouped: true },
    })
    expect(wrapper.get('[data-testid="set-layer-measures-toggle"]').attributes('aria-expanded')).toBe('true')
    expect(wrapper.get('[data-testid="set-layer-measure-row"]').text()).toContain('Climate change burden')
  })

  it('gathers working-set composites under their own heading, after the datasets', () => {
    const { wrapper } = mountList(
      ['internal-cejst', 'internal-efficacy~efficacy'],
      [COUNTY, COMPOSITE],
      { grouped: true },
    )
    const heading = wrapper.get('[data-testid="set-layer-group-working-sets"]')
    expect(heading.text()).toBe('Indexes from sets')
    expect(heading.classes()).toContain('blo-type-section')

    const rows = wrapper.findAll('[data-testid="set-layer"]')
    expect(rows).toHaveLength(2)
    expect(rows[0].text()).toContain('Disadvantaged share (CEJST)')
    expect(rows[1].text()).toContain('Political efficacy')
    // The composite never nests under a dataset — it has no `parent`.
    expect(wrapper.find('[data-testid="set-layer-measures-toggle"]').exists()).toBe(false)
  })

  it('offers no "Working sets" heading when nothing is a composite', () => {
    const { wrapper } = mountList(['internal-cejst'], [COUNTY], { grouped: true })
    expect(wrapper.find('[data-testid="set-layer-group-working-sets"]').exists()).toBe(false)
  })

  /** Nothing hidden, nothing multiplied: the same ids render whether or not
   *  `grouped` is set — a saved set's flat member list and the public
   *  categories must not change shape just because the manifest now carries
   *  `parent`/`origin`. */
  it('renders flat, exactly as before, when grouped is left unset', () => {
    const { wrapper } = mountList(['internal-cejst', 'internal-cejst~pct_pop_climate', 'internal-efficacy~efficacy'], [
      COUNTY,
      MEASURE,
      COMPOSITE,
    ])
    const rows = wrapper.findAll('[data-testid="set-layer"]')
    expect(rows).toHaveLength(3)
    expect(wrapper.find('[data-testid="set-layer-measures-toggle"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="set-layer-measure-row"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="set-layer-group-working-sets"]').exists()).toBe(false)
  })
})

/**
 * DW-5/DW-8: the pane's row IS the public map's row now (`LayerRow` at
 * compact density), so the two things the pane could never say — when a
 * layer's data is from, and what the layer actually is — are on it.
 */
describe('SetLayerList — the row says what the main map\'s row says (DW-5)', () => {
  const DATED: InternalLayerManifestEntry = {
    ...COUNTY,
    description: 'Share of a county living in a disadvantaged tract.',
    source: 'Council on Environmental Quality',
    dates: { covers: '2022-11' },
  }

  /** The fewest words, with the sentence on hover: a 288px panel over a
   *  canvas has room for "Nov 2022" and not for "As of November 2022". */
  it('shows when the data is from, short, with the sentence on hover', () => {
    const { wrapper } = mountList(['internal-cejst'], [DATED])
    const when = wrapper.get('[data-testid="layer-row-when"]')
    expect(when.text()).toBe('November 2022')
    expect(when.attributes('title')).toBe('As of November 2022')
  })

  /** A manifest with no dates block falls back to the layer's declared
   *  vintage, which is how 12 of 14 manifests get a date at all today. */
  it('falls back to the declared year when the manifest has no dates block', () => {
    const { wrapper } = mountList(['internal-plants'], [POINT])
    expect(wrapper.get('[data-testid="layer-row-when"]').text()).toBe('2022')
  })

  it('puts the description, the source and both of the dataset\'s pages behind Details', async () => {
    const { wrapper } = mountList(['internal-cejst'], [DATED])
    expect(wrapper.find('[data-testid="layer-row-detail"]').exists()).toBe(false)

    await wrapper.get('[data-testid="layer-row-details"]').trigger('click')

    expect(wrapper.get('[data-testid="layer-row-detail"]').text()).toContain(
      'Share of a county living in a disadvantaged tract.',
    )
    expect(wrapper.get('[data-testid="layer-row-source"]').text()).toBe('Council on Environmental Quality')
    expect(
      wrapper.findAll('[data-testid="layer-row-links"] a').map(a => a.attributes('href')),
    ).toEqual(['/library/cejst', '/library/cejst?tab=data'])
  })

  /** A measure is a COLUMN of its dataset and has no entry of its own, so
   *  its Details point at the dataset's page (DW-1's `parent`). */
  it('points a measure\'s pages at its dataset, not at a slug nothing serves', async () => {
    const { wrapper } = mountList(
      ['internal-cejst', 'internal-cejst~pct_pop_climate'],
      [DATED, { ...MEASURE, description: 'Climate burden percentile.' }],
      { grouped: true },
    )
    await wrapper.get('[data-testid="set-layer-measures-toggle"]').trigger('click')
    const measureRow = wrapper.get('[data-testid="set-layer-measure-row"]')
    await measureRow.get('[data-testid="layer-row-details"]').trigger('click')
    expect(
      measureRow.findAll('[data-testid="layer-row-links"] a').map(a => a.attributes('href')),
    ).toEqual(['/library/cejst', '/library/cejst?tab=data'])
  })

  /** P9-6a: readonly names the layers and offers no second control — and
   *  the Details disclosure is not a second control over the map. */
  it('still discloses a layer\'s details when the list cannot toggle it', async () => {
    const { wrapper } = mountList(['internal-cejst'], [DATED], { readonly: true })
    expect(wrapper.find('input[type="checkbox"]').exists()).toBe(false)
    await wrapper.get('[data-testid="layer-row-details"]').trigger('click')
    expect(wrapper.get('[data-testid="layer-row-detail"]').text()).toContain('Share of a county')
  })
})

/**
 * RU-3: the switch on the row.
 *
 * A point layer and its per-county roll-ups are ONE dataset (RU-2 publishes
 * the roll-ups as measures of it), so the list draws one row with one
 * checkbox and a two-state control — and the nested rows DW-1 already draws
 * beneath a dataset become the choice of which roll-up.
 */
describe('SetLayerList — Points | By county (RU-3)', () => {
  const COUNT: InternalLayerManifestEntry = {
    ...COUNTY,
    id: 'internal-plants~count',
    slug: 'plants~count',
    name: 'Power plants per county',
    dataType: 'count',
    unit: 'plants',
    parent: 'internal-plants',
    origin: 'rollup',
  }
  const PER_10K: InternalLayerManifestEntry = {
    ...COUNT,
    id: 'internal-plants~per_10k',
    slug: 'plants~per_10k',
    name: 'Power plants per 10,000 residents',
    dataType: 'index',
  }

  const IDS = ['internal-plants', 'internal-plants~count', 'internal-plants~per_10k']
  const MANIFEST = [POINT, COUNT, PER_10K]

  it('renders the switch on the point layer’s row, and on no other row', () => {
    const { wrapper } = mountList([...IDS, 'internal-cejst'], [...MANIFEST, COUNTY], { grouped: true })
    const rows = wrapper.findAll('[data-testid="set-layer"]')
    expect(rows).toHaveLength(2)
    // The point layer's row, and not the county table's beside it.
    expect(rows[0].find('[data-testid="layer-row-views"]').exists()).toBe(true)
    expect(rows[1].find('[data-testid="layer-row-views"]').exists()).toBe(false)
    const views = rows[0].get('[data-testid="layer-row-views"]')
    expect(views.attributes('role')).toBe('group')
    expect(views.get('[data-testid="layer-row-view-points"]').text()).toBe('Points')
    expect(views.get('[data-testid="layer-row-view-county"]').text()).toBe('By county')
    // It opens on the points, and says which state it is in.
    expect(views.get('[data-testid="layer-row-view-points"]').attributes('aria-pressed')).toBe('true')
    expect(views.get('[data-testid="layer-row-view-county"]').attributes('aria-pressed')).toBe('false')
  })

  /** A point layer the server publishes no roll-up for has no county view,
   *  and must not be offered a switch that could only fail. */
  it('offers no switch to a drawn layer with no roll-ups', () => {
    const { wrapper } = mountList(['internal-plants'], [POINT], { grouped: true })
    expect(wrapper.find('[data-testid="layer-row-views"]').exists()).toBe(false)
  })

  it('still keeps ONE checkbox on the row', () => {
    const { wrapper } = mountList(IDS, MANIFEST, { grouped: true })
    expect(wrapper.get('[data-testid="set-layer"]').findAll('input[type="checkbox"]')).toHaveLength(1)
  })

  it('By county selects ~count and deselects the overlay', async () => {
    const { wrapper, state } = mountList(IDS, MANIFEST, { grouped: true })
    await wrapper.get('[data-testid="set-layer"] input').setValue(true)
    expect(state.layers.points.value).toEqual(['internal-plants'])

    await wrapper.get('[data-testid="layer-row-view-county"]').trigger('click')

    expect(state.layers.internal.value).toEqual(['internal-plants~count'])
    expect(state.layers.points.value).toEqual([])
    expect(
      wrapper.get('[data-testid="layer-row-view-county"]').attributes('aria-pressed'),
    ).toBe('true')
  })

  it('nests the roll-ups under the point layer, and lets one of them pick the view', async () => {
    const { wrapper, state } = mountList(IDS, MANIFEST, { grouped: true })
    expect(wrapper.get('[data-testid="set-layer-measures-toggle"]').text()).toBe('2 measures')

    await wrapper.get('[data-testid="set-layer-measures-toggle"]').trigger('click')
    const measures = wrapper.findAll('[data-testid="set-layer-measure-row"]')
    expect(measures.map(row => row.text())).toEqual([
      expect.stringContaining('Power plants per county'),
      expect.stringContaining('Power plants per 10,000 residents'),
    ])

    await measures[1].get('input').setValue(true)

    expect(state.layers.internal.value).toEqual(['internal-plants~per_10k'])
    expect(
      wrapper.get('[data-testid="layer-row-view-county"]').attributes('aria-pressed'),
    ).toBe('true')
  })

  it('returns to the same view when the checkbox goes off and on', async () => {
    const { wrapper, state } = mountList(IDS, MANIFEST, { grouped: true })
    await wrapper.get('[data-testid="set-layer"] input').setValue(true)
    await wrapper.get('[data-testid="layer-row-view-county"]').trigger('click')

    await wrapper.get('[data-testid="set-layer"] input').setValue(false)
    expect(state.layers.internal.value).toEqual([])
    expect(wrapper.get('[data-testid="set-layer"] input').element).toHaveProperty('checked', false)

    await wrapper.get('[data-testid="set-layer"] input').setValue(true)
    expect(state.layers.internal.value).toEqual(['internal-plants~count'])
    expect(state.layers.points.value).toEqual([])
  })

  /** P9-6a's rule: a list that cannot toggle a layer offers no control over
   *  the map, and the switch is a control over the map. */
  it('offers no switch when the list is readonly', () => {
    const { wrapper } = mountList(IDS, MANIFEST, { grouped: true, readonly: true })
    expect(wrapper.find('[data-testid="layer-row-views"]').exists()).toBe(false)
  })
})
