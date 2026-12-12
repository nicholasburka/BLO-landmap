import { describe, it, expect, beforeEach } from 'vitest'
import { mount } from '@vue/test-utils'
import LayerControls from '../LayerControls.vue'
import type { LayerDefinition } from '@/config/layerRegistry'

/**
 * The public map's Layers tab (DP-C3, placement 1).
 *
 * This file used to pin seven hand-coded `.category-header` blocks and an
 * "Internal" accordion of 220 flat toggles. `LayerBrowser` is the list now,
 * so what is pinned here is the WIRING — which of this component's twelve
 * toggles each row goes down, which rows get a weight slider, and the two
 * switches that are not layers and stay outside the browser.
 */
const internalDef: LayerDefinition = {
  id: 'internal-target-index',
  name: 'Target index',
  category: 'internal',
  topic: 'land',
  dataType: 'index',
  direction: 'higher_better',
  unit: '',
  range: { min: 0, max: 100 },
  description: 'Where to look first.',
  source: 'BLO internal',
  year: 2026,
  dataPath: '',
  dataKey: 'target-index',
  gradient: { css: '', lowLabel: 'Lower', highLabel: 'Higher' },
  formatValue: v => String(v),
}

const RouterLinkStub = { props: ['to'], template: '<a :href="to"><slot /></a>' }
const mountOpts = { global: { stubs: { RouterLink: RouterLinkStub } } }

const baseProps = {
  demographicLayers: [],
  selectedDemographicLayers: [],
  showContaminationLayers: false,
  showContaminationChoropleth: false,
}

type Browser = ReturnType<typeof mount>

/** Every topic group open, so a spec can see the rows. The browser opens
 *  collapsed on purpose — that is the ticket — so this is what a reader's
 *  first press does, once per heading. */
async function openAll(w: Browser): Promise<void> {
  for (const head of w.findAll('[data-testid="layer-browser-group"]')) {
    if (head.attributes('aria-expanded') === 'false') await head.trigger('click')
  }
}

const groupLabels = (w: Browser) => w.findAll('.lb-group-name').map(el => el.text())

beforeEach(() => {
  window.sessionStorage.clear()
})

describe('LayerControls — the library\'s layers (P5-18, DP-C3)', () => {
  it('lists nothing internal when the prop is absent or empty (public map)', () => {
    for (const props of [baseProps, { ...baseProps, internalLayers: [] }]) {
      const w = mount(LayerControls, { props, ...mountOpts })
      expect(w.find('[data-testid="internal-layers-header"]').exists()).toBe(false)
      expect(w.text()).not.toContain('Target index')
    }
  })

  /**
   * DW-5: the `ⓘ` tooltip is a Details disclosure now, in `LayerRow`, and it
   * carries three things the hover popup did not — the source on its own
   * line, the About/Data links that used to sit beside the name, and the
   * year. Same facts, one control, reachable by touch.
   */
  it('lists an internal layer under its topic, with its details behind a disclosure', async () => {
    const w = mount(LayerControls, {
      props: { ...baseProps, devModeOnly: true, internalLayers: [internalDef], selectedInternalLayers: [] },
      ...mountOpts,
    })
    // Its subject, from the manifest's own `topic` — not an "Internal" block.
    expect(groupLabels(w)).toEqual(['Land'])
    await openAll(w)
    const box = w.get('#internal-target-index')
    expect((box.element as HTMLInputElement).checked).toBe(false)

    // DW-8: the year, on the row, without opening anything.
    expect(w.get('[data-testid="layer-row-when"]').text()).toBe('Data from 2026')

    expect(w.find('[data-testid="layer-row-detail"]').exists()).toBe(false)
    await w.get('[data-testid="layer-row-details"]').trigger('click')
    expect(w.get('[data-testid="layer-row-detail"]').text()).toContain('Where to look first.')
    expect(w.get('[data-testid="layer-row-source"]').text()).toBe('BLO internal')
    expect(w.findAll('[data-testid="layer-row-links"] a').map(a => a.attributes('href'))).toEqual([
      '/library/target-index',
      '/library/target-index?tab=data',
    ])

    await box.trigger('change')
    expect(w.emitted('toggle-internal')).toEqual([['internal-target-index']])
  })

  /** DP-C1: a layer nobody has filed is named, not dropped — an untagged
   *  layer is not a defect, and a missing row is a count that lies. */
  it('files a layer with no topic under its own heading rather than hiding it', async () => {
    const w = mount(LayerControls, {
      props: {
        ...baseProps,
        devModeOnly: true,
        internalLayers: [{ ...internalDef, topic: null }],
        selectedInternalLayers: [],
      },
      ...mountOpts,
    })
    expect(groupLabels(w)).toEqual(['Not filed'])
    await openAll(w)
    expect(w.text()).toContain('Target index')
  })

  /** The `ⓘ` is gone from every row, along with the `setTimeout` that used to
   *  position its popup over the whole document. */
  it('wears no tooltip glyph anywhere in the panel', async () => {
    const w = mount(LayerControls, {
      props: {
        ...baseProps,
        demographicLayers: [{ id: 'pct_Black', name: 'Percent Black', visible: false }],
        internalLayers: [internalDef],
        contaminationLayers: [],
        selectedInternalLayers: [],
        devModeOnly: true,
      },
      ...mountOpts,
    })
    await openAll(w)
    expect(w.text()).not.toContain('ⓘ')
    expect(w.find('.tooltip-icon').exists()).toBe(false)
    expect(w.find('.tooltip-popup').exists()).toBe(false)
  })

  it('shows scoring controls for a selected internal layer', async () => {
    const w = mount(LayerControls, {
      props: {
        ...baseProps,
        internalLayers: [internalDef],
        selectedInternalLayers: ['internal-target-index'],
        showScoringControls: true,
        layerWeights: { 'internal-target-index': 7 },
      },
      ...mountOpts,
    })
    // The group holding a selected layer opens itself.
    expect((w.get('#internal-target-index').element as HTMLInputElement).checked).toBe(true)
    const slider = w.get('input[type="range"]')
    expect((slider.element as HTMLInputElement).value).toBe('7')
    await slider.setValue('2')
    expect(w.emitted('update-weight')).toEqual([['internal-target-index', 2]])
  })

  /**
   * Shaded state maps (Nick, 2026-12-08). It lists like a county layer — same
   * toggle, same event — with one difference the reader can act on: no weight
   * slider, because a layer carrying one number per state is not a term in a
   * county score and a slider that cannot change the answer is worse than no
   * slider.
   */
  it('lists a shaded state layer with its geography word, and gives it no weight slider', async () => {
    const stateDef: LayerDefinition = {
      ...internalDef,
      id: 'internal-supply-laws',
      name: 'Projected homes',
      geometry: 'state',
      dataType: 'count',
      unit: 'homes per year',
      dataKey: 'supply-laws',
    }
    const w = mount(LayerControls, {
      props: {
        ...baseProps,
        devModeOnly: true,
        internalLayers: [stateDef, internalDef],
        selectedInternalLayers: ['internal-supply-laws', 'internal-target-index'],
        showScoringControls: true,
      },
      ...mountOpts,
    })
    await openAll(w)
    const rows = w.findAll('[data-testid="layer-browser-row"]')
    expect(rows[0].text()).toContain('Projected homes')
    expect(rows[0].get('.layer-row-shape').text()).toBe('state')
    expect(rows[0].find('input[type="range"]').exists()).toBe(false)
    // The county layer beside it keeps its slider.
    expect(rows[1].get('.layer-row-shape').text()).toBe('county')
    expect(rows[1].find('input[type="range"]').exists()).toBe(true)
    // A choropleth either way, so neither carries a swatch.
    expect(rows[0].find('[data-testid="layer-row-swatch"]').exists()).toBe(false)

    await rows[0].get('input[type="checkbox"]').trigger('change')
    expect(w.emitted('toggle-internal')).toEqual([['internal-supply-laws']])
  })

  it('lists point layers with a swatch and emits toggle-internal-point (P5-24)', async () => {
    const w = mount(LayerControls, {
      props: {
        ...baseProps,
        devModeOnly: true,
        internalPointLayers: [{ geometry: 'point', width: null, id: 'internal-orgs-hq', slug: 'orgs-hq', name: 'Organizations (HQ)', description: 'HQ points', source: 'BLO research', color: '#123456', popupFields: ['Tier'], detailFields: [], topic: 'network' }],
        selectedInternalFeatureLayers: [],
      },
      ...mountOpts,
    })
    expect(groupLabels(w)).toEqual(['Network'])
    await openAll(w)
    const item = w.get('[data-testid="layer-browser-row"]')
    expect(item.text()).toContain('Organizations (HQ)')
    await item.get('[data-testid="layer-row-details"]').trigger('click')
    expect(item.findAll('[data-testid="layer-row-links"] a').map(a => a.attributes('href'))).toEqual(['/library/orgs-hq', '/library/orgs-hq?tab=data'])
    expect(item.get('[data-testid="layer-row-swatch"]').attributes('style')).toContain('rgb(18, 52, 86)')
    expect(item.find('input[type="range"]').exists()).toBe(false) // overlays don't score
    await item.get('input[type="checkbox"]').trigger('change')
    expect(w.emitted('toggle-internal-point')).toEqual([['internal-orgs-hq']])
  })

  // P7-9: a state layer's swatch is the third shape — an area, drawn at the
  // wash's own opacity inside a solid border, which is the two paint layers
  // the map draws for it.
  it('draws a state layer\'s swatch as an area', async () => {
    const w = mount(LayerControls, {
      props: {
        ...baseProps,
        devModeOnly: true,
        internalPointLayers: [
          { geometry: 'state', width: null, id: 'internal-permits', slug: 'permits', name: 'Permitting by state', description: '', source: '', color: '#2f855a', popupFields: [], detailFields: ['Process'], topic: 'housing' },
        ],
        selectedInternalFeatureLayers: ['internal-permits'],
      },
      ...mountOpts,
    })
    await openAll(w)
    const swatch = w.get('[data-testid="layer-browser-row"] [data-testid="layer-row-swatch"]')
    expect(swatch.classes()).toContain('layer-row-swatch--state')
    expect(swatch.classes()).not.toContain('layer-row-swatch--line')
    expect(swatch.attributes('style')).toContain('rgb(47, 133, 90)')
    // Still an overlay: no weight slider.
    expect(w.find('[data-testid="layer-browser-row"] input[type="range"]').exists()).toBe(false)
  })

  // P7-3: the swatch is the only thing in the panel that says which overlay
  // will draw as a corridor rather than as dots, so it is drawn as a stroke.
  it('draws a line layer\'s swatch as a stroke, beside a point layer\'s dot', async () => {
    const w = mount(LayerControls, {
      props: {
        ...baseProps,
        devModeOnly: true,
        internalPointLayers: [
          { geometry: 'point', width: null, id: 'internal-orgs-hq', slug: 'orgs-hq', name: 'Organizations (HQ)', description: '', source: '', color: '#123456', popupFields: [], detailFields: [], topic: 'network' },
          { geometry: 'line', width: 3, id: 'internal-transmission', slug: 'transmission', name: 'Transmission lines', description: '', source: '', color: '#2b6cb0', popupFields: [], detailFields: [], topic: 'network' },
        ],
        selectedInternalFeatureLayers: ['internal-transmission'],
      },
      ...mountOpts,
    })
    await openAll(w)
    const items = w.findAll('[data-testid="layer-browser-row"]')
    expect(items).toHaveLength(2)
    expect(items[0].get('[data-testid="layer-row-swatch"]').classes()).not.toContain('layer-row-swatch--line')
    expect(items[1].get('[data-testid="layer-row-swatch"]').classes()).toContain('layer-row-swatch--line')
    expect(items[1].text()).toContain('Transmission lines')
    // An overlay is an overlay: a line gets no weight slider either.
    expect(items[1].find('input[type="range"]').exists()).toBe(false)
    expect((items[1].get('input[type="checkbox"]').element as HTMLInputElement).checked).toBe(true)
  })
})

/**
 * DP-C4: People is People everywhere.
 *
 * The seven blocks this file used to render were headed "Demographics",
 * "Economic Indicators", "Housing & Affordability", "Racial Equity",
 * "Transportation", "Environment" and "Health" — five of them disagreeing
 * with the taxonomy the rest of the product reads. And `life_expectancy` was
 * hard-coded into the Demographics block although the registry files it
 * `health`, so the one layer the two vocabularies disagreed about sat under
 * the wrong one.
 */
describe('LayerControls — the public categories on the taxonomy (DP-C4)', () => {
  const publicProps = {
    ...baseProps,
    demographicLayers: [
      { id: 'combined_scores_v2', name: 'BLO Livability Index', visible: true },
      { id: 'pct_Black', name: 'Percent Black', visible: false },
      { id: 'life_expectancy', name: 'Life expectancy', visible: false },
    ],
    economicLayers: [{ id: 'avg_weekly_wage', name: 'Average weekly wage', file: '', color: '#000', visible: false }],
    housingLayers: [
      { id: 'median_home_value', name: 'Median home value', file: '', color: '#000', visible: false },
      // Filed `equity` in the registry, toggled through the HOUSING array —
      // the disagreement DP-C4 is about, from the other side.
      { id: 'homeownership_by_race', name: 'Black homeownership', file: '', color: '#000', visible: false },
    ],
    equityLayers: [{ id: 'poverty_by_race', name: 'Black poverty', file: '', color: '#000', visible: false }],
    transportationLayers: [{ id: 'commute_time', name: 'Commute time', file: '', color: '#000', visible: false }],
    devModeOnly: true,
  }

  it('heads every group with the taxonomy\'s own words', () => {
    const w = mount(LayerControls, { props: publicProps, ...mountOpts })
    expect(groupLabels(w)).toEqual(['People', 'Jobs and income', 'Housing', 'Equity', 'Getting to work', 'Health'])
    for (const old of ['Demographics', 'Economic Indicators', 'Housing &', 'Racial Equity']) {
      expect(w.text()).not.toContain(old)
    }
    expect(w.find('.category-header').exists()).toBe(false)
  })

  it('files a layer by its OWN category, and still toggles it down its own array', async () => {
    const w = mount(LayerControls, { props: publicProps, ...mountOpts })
    const health = w.findAll('[data-testid="layer-browser-group"]').find(h => h.text().includes('Health'))
    await health?.trigger('click')
    // Filed under Health…
    expect(w.get('[data-testid="layer-browser-row"]').text()).toContain('Life expectancy')
    // …and toggled through the demographic array, which is where it lives.
    await w.get('#life_expectancy').trigger('change')
    expect(w.emitted('toggle-demographic')).toEqual([['life_expectancy']])

    // And the same again for a HOUSING-array layer the registry files under
    // Equity: the group follows the registry, the toggle follows the array.
    const equity = w.findAll('[data-testid="layer-browser-group"]').find(h => h.text().includes('Equity'))
    await equity?.trigger('click')
    expect(w.find('#homeownership_by_race').exists()).toBe(true)
    await w.get('#homeownership_by_race').trigger('change')
    expect(w.emitted('toggle-housing')).toEqual([['homeownership_by_race']])
  })

  /** The index is the map's own default, not one subject among fourteen: it
   *  stays a switch above the browser, and it is not a row inside it. */
  it('keeps the index out of the groups, as a switch of its own', async () => {
    const w = mount(LayerControls, { props: publicProps, ...mountOpts })
    const index = w.get('#combined_scores_v2')
    expect((index.element as HTMLInputElement).checked).toBe(false)
    expect(w.find('[data-testid="layer-browser"] #combined_scores_v2').exists()).toBe(false)
    await index.trigger('change')
    expect(w.emitted('toggle-demographic')).toEqual([['combined_scores_v2']])
  })
})

/**
 * P5-74: a contamination GeoJSON is fetched the first time its checkbox goes
 * on, so the row has to say what is happening — and give the user a way back
 * in when the download fails.
 */
describe('LayerControls — contamination rows load on demand (P5-74)', () => {
  const site = (status?: 'loading' | 'loaded' | 'error', visible = false) => ({
    id: 'superfund_sites',
    name: 'Superfund Sites',
    file: '/datasets/epa-contamination/superfund_sites.geojson',
    color: '#FFFF00',
    visible,
    status,
  })

  async function withSites(layer: ReturnType<typeof site>) {
    const w = mount(LayerControls, { props: { ...baseProps, contaminationLayers: [layer] }, ...mountOpts })
    await openAll(w)
    return w
  }

  it('files the site layers under Environment, beside the county choropleth of the same data', async () => {
    const w = await withSites(site())
    expect(groupLabels(w)).toEqual(['Environment'])
    expect(w.text()).toContain('Superfund Sites')
    expect(w.text()).toContain('County-Level Polluted Site Comparison')
  })

  it('keeps the master switch over all five outside the browser — it is not a layer', async () => {
    const w = await withSites(site())
    expect(w.find('#all-contamination-sites').exists()).toBe(true)
    expect(w.find('[data-testid="layer-browser"] #all-contamination-sites').exists()).toBe(false)
    await w.get('#all-contamination-sites').trigger('change')
    expect(w.emitted('toggle-contamination-layers')).toEqual([[]])
  })

  it('shows nothing extra on a layer nobody has asked for', async () => {
    const w = await withSites(site())
    expect(w.find('[data-testid="layer-browser-loading"]').exists()).toBe(false)
    expect(w.find('[data-testid="layer-browser-error"]').exists()).toBe(false)
    expect((w.get('#superfund_sites').element as HTMLInputElement).disabled).toBe(false)
    w.unmount()
  })

  it('says "Loading…" on the row, checkbox on but held, while the GeoJSON is on the way', async () => {
    const w = await withSites(site('loading', true))
    expect(w.get('[data-testid="layer-browser-loading"]').text()).toBe('Loading…')
    const box = w.get('#superfund_sites').element as HTMLInputElement
    expect(box.checked).toBe(true)
    expect(box.disabled).toBe(true)
    w.unmount()
  })

  it('offers a retry when the download failed, with the layer back off', async () => {
    const w = await withSites(site('error'))
    const retry = w.get('[data-testid="layer-browser-error"]')
    expect(retry.text()).toBe('Could not load — try again')
    expect((w.get('#superfund_sites').element as HTMLInputElement).checked).toBe(false)
    await retry.trigger('click')
    expect(w.emitted('retry-contamination')).toEqual([['superfund_sites']])
    expect(w.emitted('toggle-contamination')).toBeUndefined()
    w.unmount()
  })

  it('is a plain row again once the layer is loaded, and toggling emits toggle-contamination', async () => {
    const w = await withSites(site('loaded', true))
    expect(w.find('[data-testid="layer-browser-loading"]').exists()).toBe(false)
    expect(w.find('[data-testid="layer-browser-error"]').exists()).toBe(false)
    await w.get('#superfund_sites').trigger('change')
    expect(w.emitted('toggle-contamination')).toEqual([['superfund_sites']])
    w.unmount()
  })

  it('toggles the county choropleth through its own boolean, not a category array', async () => {
    const w = await withSites(site())
    await w.get('#contamination').trigger('change')
    expect(w.emitted('toggle-contamination-choropleth')).toEqual([[]])
  })
})
