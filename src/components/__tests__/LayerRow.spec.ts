import { describe, it, expect } from 'vitest'
import { mount } from '@vue/test-utils'
import LayerRow from '../LayerRow.vue'
import type { RowLayer } from '@/lib/layerRow'

/**
 * DW-5: one row, two densities.
 *
 * The defect Nick reported is that a pane says less about a layer than the
 * main map does — so the thing these tests pin hardest is that both densities
 * reach the same FACTS. The pane's row is shorter, not thinner: the date comes
 * in fewer words and the sentence moves to the title attribute, and everything
 * else (description, source, About, Data) is behind the same disclosure in
 * both.
 */

const RouterLinkStub = { props: ['to'], template: '<a :href="to"><slot /></a>' }
const mountOpts = { global: { stubs: { RouterLink: RouterLinkStub } } }

const COUNTY: RowLayer = {
  id: 'internal-cejst',
  name: 'Disadvantaged share (CEJST)',
  geometry: 'county',
  year: 2022,
  when: 'Data from 2022',
  whenShort: '2022',
  description: 'Share of a county living in a disadvantaged tract.',
  source: 'CEQ',
  aboutHref: '/library/cejst-county-burden',
  dataHref: '/library/cejst-county-burden?tab=data',
  kind: 'scored',
}

const POINTS: RowLayer = {
  id: 'internal-plants',
  name: 'Power plants',
  geometry: 'point',
  year: 2024,
  when: 'Data from 2024',
  whenShort: '2024',
  description: 'Operating generators.',
  source: 'EIA',
  color: '#dc2626',
  kind: 'point',
}

function row(layer: RowLayer, props: Record<string, unknown> = {}) {
  return mount(LayerRow, {
    props: { layer, checked: false, density: 'compact', ...props },
    ...mountOpts,
  })
}

describe('LayerRow — what a row says (DW-5, DW-8)', () => {
  it('names the layer, when its data is from, and what shape it draws', () => {
    const w = row(COUNTY)
    expect(w.get('.layer-row-name').text()).toBe('Disadvantaged share (CEJST)')
    expect(w.get('[data-testid="layer-row-when"]').text()).toBe('2022')
    expect(w.get('.layer-row-shape').text()).toBe('county')
  })

  /** The pane is 288px wide: "Data from" is worth five characters of a Lens
   *  row and not worth a third of a pane row, so the sentence moves to the
   *  title. `LensLegend`'s own split since P7-10. */
  it('spells the date out at full density and shortens it in a pane', () => {
    const compact = row(COUNTY)
    expect(compact.get('[data-testid="layer-row-when"]').text()).toBe('2022')
    expect(compact.get('[data-testid="layer-row-when"]').attributes('title')).toBe('Data from 2022')

    const full = row(COUNTY, { density: 'full' })
    expect(full.get('[data-testid="layer-row-when"]').text()).toBe('Data from 2022')
  })

  /** 12 of 14 layer-bearing manifests carry no dates at all today. An
   *  untagged layer is not a defect (P6-19) — it is a row with no date on it. */
  it('prints no date at all for a layer that declares none', () => {
    const w = row({ ...COUNTY, year: null, when: '', whenShort: '' })
    expect(w.find('[data-testid="layer-row-when"]').exists()).toBe(false)
    expect(w.get('.layer-row-name').text()).toBe('Disadvantaged share (CEJST)')
  })

  it('reflects the selection and emits toggle with the layer id', async () => {
    const w = row(POINTS, { checked: true })
    const box = w.get('input[type="checkbox"]')
    expect((box.element as HTMLInputElement).checked).toBe(true)
    await box.trigger('change')
    expect(w.emitted('toggle')).toEqual([['internal-plants']])
  })

  /** P5-74: the row is held, not hidden, while its own data is on the way. */
  it('holds the checkbox while the layer is loading', () => {
    const w = row(POINTS, { checked: true, disabled: true })
    expect((w.get('input[type="checkbox"]').element as HTMLInputElement).disabled).toBe(true)
  })

  /** P9-6a: when something else owns "is this layer in" — a formula's
   *  sliders — the row names the layer and offers no second control. */
  it('offers no checkbox at all for a fixed row', () => {
    const w = row(COUNTY, { fixed: true })
    expect(w.find('input[type="checkbox"]').exists()).toBe(false)
    expect(w.get('.layer-row-label').classes()).toContain('fixed')
    expect(w.text()).toContain('Disadvantaged share (CEJST)')
  })
})

describe('LayerRow — the swatch is the shape (P5-24, P7-3, P7-9)', () => {
  it('draws a point layer as a dot in its own colour', () => {
    const swatch = row(POINTS).get('[data-testid="layer-row-swatch"]')
    expect(swatch.attributes('style')).toContain('rgb(220, 38, 38)')
    expect(swatch.classes()).not.toContain('layer-row-swatch--line')
  })

  it('draws a line as a stroke and a state as an area', () => {
    expect(
      row({ ...POINTS, kind: 'line', geometry: 'line' }).get('[data-testid="layer-row-swatch"]').classes(),
    ).toContain('layer-row-swatch--line')
    expect(
      row({ ...POINTS, kind: 'state', geometry: 'state' }).get('[data-testid="layer-row-swatch"]').classes(),
    ).toContain('layer-row-swatch--state')
  })

  /** A choropleth is a gradient; the legend reads it. One flat square would
   *  be a colour that is on no part of the map. */
  it('draws no swatch for a scored layer, which has no one colour', () => {
    expect(row(COUNTY).find('[data-testid="layer-row-swatch"]').exists()).toBe(false)
  })
})

describe('LayerRow — the tooltip became a disclosure (DW-5)', () => {
  it('starts closed, says so, and reveals description, source and both links', async () => {
    const w = row(COUNTY)
    const details = w.get('[data-testid="layer-row-details"]')
    expect(details.text()).toBe('Details')
    expect(details.attributes('aria-expanded')).toBe('false')
    expect(w.find('[data-testid="layer-row-detail"]').exists()).toBe(false)

    await details.trigger('click')

    expect(w.get('[data-testid="layer-row-details"]').attributes('aria-expanded')).toBe('true')
    const detail = w.get('[data-testid="layer-row-detail"]')
    expect(detail.text()).toContain('Share of a county living in a disadvantaged tract.')
    expect(w.get('[data-testid="layer-row-source"]').text()).toBe('CEQ')
    expect(w.findAll('[data-testid="layer-row-links"] a').map(a => a.attributes('href'))).toEqual([
      '/library/cejst-county-burden',
      '/library/cejst-county-burden?tab=data',
    ])

    await details.trigger('click')
    expect(w.find('[data-testid="layer-row-detail"]').exists()).toBe(false)
  })

  /** Both densities, because "the pane shows less about a layer than the main
   *  map does" is the defect this ticket opens with. */
  it('discloses the same facts at full density', async () => {
    const w = row(COUNTY, { density: 'full' })
    await w.get('[data-testid="layer-row-details"]').trigger('click')
    expect(w.get('[data-testid="layer-row-detail"]').text()).toContain('Share of a county living')
    expect(w.findAll('[data-testid="layer-row-links"] a')).toHaveLength(2)
  })

  /** A Show in P9-13's sense: it changes what is on this screen, costs
   *  nothing and is reversible. */
  it('is a Show, not a Write, and carries no glyph of any kind', () => {
    const w = row(COUNTY)
    const details = w.get('[data-testid="layer-row-details"]')
    expect(details.classes()).toContain('blo-act')
    expect(details.classes()).not.toContain('blo-act--write')
    // The `ⓘ` it replaces, and every other glyph a row has ever worn.
    expect(w.text()).not.toMatch(/[ⓘ▶↑↓×]/)
  })

  it('offers nothing to press when there is nothing to disclose', () => {
    const w = row({ id: 'all-sites', name: 'All Individual Sites', kind: 'site' })
    expect(w.find('[data-testid="layer-row-details"]').exists()).toBe(false)
    expect(w.text()).toBe('All Individual Sites')
  })

  /** A pressable control inside a <label> is two controls for one press —
   *  the disclosure would also work the checkbox beside it. */
  it('does not also toggle the layer it describes', async () => {
    const w = row(COUNTY)
    await w.get('[data-testid="layer-row-details"]').trigger('click')
    expect(w.emitted('toggle')).toBeUndefined()
  })
})

describe('LayerRow — scoring, only where it belongs (DW-5)', () => {
  it('renders no weight or direction until the host asks for them', () => {
    expect(row(COUNTY, { density: 'full' }).find('input[type="range"]').exists()).toBe(false)
  })

  it('renders the weight slider and direction toggle, and forwards both', async () => {
    const w = row(COUNTY, {
      density: 'full',
      checked: true,
      showScoring: true,
      weight: 7,
      direction: 'lower_better',
      range: { min: 0, max: 100 },
      unit: '%',
    })
    const slider = w.get('input[type="range"]')
    expect((slider.element as HTMLInputElement).value).toBe('7')

    await slider.setValue('9')
    expect(w.emitted('update-weight')).toEqual([['internal-cejst', 9]])

    await w.get('.direction-toggle').trigger('click')
    expect(w.emitted('update-direction')).toEqual([['internal-cejst', 'higher_better']])
  })

  /** An overlay scores in nothing, so a point row never gets a weight even
   *  when the panel's scoring controls are on. */
  it('leaves an overlay unweighted', () => {
    expect(row(POINTS, { density: 'full', checked: true }).find('input[type="range"]').exists()).toBe(false)
  })
})

/**
 * RU-3: the switch on the row.
 *
 * The row draws it and emits; what the two states MEAN is the host's — the
 * question "does this layer have a county view" is about the manifest and the
 * selection, neither of which a row holds.
 */
describe('LayerRow — Points | By county (RU-3)', () => {
  it('draws no switch at all unless the host says which view this is', () => {
    expect(row(POINTS).find('[data-testid="layer-row-views"]').exists()).toBe(false)
    expect(row(COUNTY).find('[data-testid="layer-row-views"]').exists()).toBe(false)
  })

  it('says which state it is in, and keeps the row’s one checkbox', () => {
    const w = row(POINTS, { rollupView: 'county' })
    expect(w.get('[data-testid="layer-row-view-points"]').attributes('aria-pressed')).toBe('false')
    expect(w.get('[data-testid="layer-row-view-county"]').attributes('aria-pressed')).toBe('true')
    expect(w.findAll('input[type="checkbox"]')).toHaveLength(1)
    // A group with a name, so a screen reader says what the two buttons are
    // a choice between.
    expect(w.get('[data-testid="layer-row-views"]').attributes('aria-label')).toBe(
      'How to show Power plants',
    )
  })

  it('names the first state for what the layer actually draws', () => {
    expect(row(POINTS, { rollupView: 'points' }).get('[data-testid="layer-row-view-points"]').text()).toBe('Points')
    const lines: RowLayer = { ...POINTS, id: 'internal-transmission', name: 'Transmission lines', kind: 'line' }
    expect(row(lines, { rollupView: 'points' }).get('[data-testid="layer-row-view-points"]').text()).toBe('Lines')
  })

  it('emits the view that was pressed, and never also toggles the checkbox', async () => {
    const w = row(POINTS, { rollupView: 'points' })
    await w.get('[data-testid="layer-row-view-county"]').trigger('click')
    expect(w.emitted('set-view')).toEqual([['internal-plants', 'county']])
    // One control, one decision.
    expect(w.emitted('toggle')).toBeUndefined()
  })

  it('is reachable by keyboard, because it is a pair of buttons', () => {
    const w = row(POINTS, { rollupView: 'points' })
    const buttons = w.findAll('[data-testid="layer-row-views"] button')
    expect(buttons).toHaveLength(2)
    expect(buttons.every(b => b.attributes('type') === 'button')).toBe(true)
    expect(buttons.some(b => b.attributes('tabindex') === '-1')).toBe(false)
  })
})
