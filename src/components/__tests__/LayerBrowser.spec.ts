import { describe, it, expect, beforeEach } from 'vitest'
import { mount } from '@vue/test-utils'
import LayerBrowser from '../LayerBrowser.vue'
import type { BrowserLayer } from '@/lib/layerBrowser'

/**
 * DP-C2/DP-C3: one browser, two modes, four surfaces.
 *
 * What these pin is the browser's CONTRACT, because four hosts depend on it:
 * groups collapsed with honest counts, DW-1's nesting inside them, a search
 * that reaches a measure through its dataset, chips that only offer what is
 * there, a keyboard that works without a mouse, and — the whole reason the
 * component exists — the host deciding what a selection MEANS.
 */

const RouterLinkStub = { props: ['to'], template: '<a :href="to"><slot /></a>' }
const mountOpts = { global: { stubs: { RouterLink: RouterLinkStub } } }

/** The year every vintage assertion is measured from. */
const NOW = 2026

const WATER: BrowserLayer = {
  row: {
    id: 'internal-water',
    name: 'Drinking water systems',
    geometry: 'county',
    year: 2024,
    when: 'Data from 2024',
    whenShort: '2024',
    source: 'US EPA',
    kind: 'scored',
  },
  topic: 'water',
  channel: 'internal',
}

const WATER_RATE: BrowserLayer = {
  row: { id: 'internal-water~rate', name: 'Violations per 10k', geometry: 'county', year: 2024, kind: 'scored' },
  topic: 'water',
  parent: 'internal-water',
  origin: 'dataset',
  unit: 'violations',
  channel: 'internal',
}

const ORGS: BrowserLayer = {
  row: { id: 'internal-orgs', name: 'Organizations', geometry: 'point', year: 2026, kind: 'point', color: '#123456' },
  topic: 'network',
  channel: 'drawn',
}

const PUBLIC_BLACK: BrowserLayer = {
  row: { id: 'pct_Black', name: 'Percent Black', geometry: 'county', year: 2022, kind: 'scored' },
  topic: 'demographic',
  isPublic: true,
  channel: 'demographic',
}

const SAVED_VIEW: BrowserLayer = {
  row: { id: 'memphis~score', name: 'Target index', geometry: 'county', kind: 'scored' },
  topic: null,
  origin: 'working-set',
  channel: 'internal',
}

const ALL = [WATER, WATER_RATE, ORGS, PUBLIC_BLACK, SAVED_VIEW]

function browser(props: Record<string, unknown> = {}, options: Record<string, unknown> = {}) {
  return mount(LayerBrowser, {
    props: { surface: 'spec', layers: ALL, selected: [], now: NOW, ...props },
    ...mountOpts,
    ...options,
  })
}

/** "Water · 2" — the heading as a reader reads it, out of the two elements
 *  that carry it (the name and the count are separate so the count can be
 *  found on its own). */
const groupNames = (w: ReturnType<typeof browser>) =>
  w.findAll('[data-testid="layer-browser-group"]').map(
    b => `${b.get('.lb-group-name').text()} · ${b.get('[data-testid="layer-browser-group-count"]').text()}`,
  )

const openGroups = (w: ReturnType<typeof browser>) =>
  w
    .findAll('[data-testid="layer-browser-group"]')
    .filter(b => b.attributes('aria-expanded') === 'true')
    .map(b => b.get('.lb-group-name').text())

beforeEach(() => {
  window.sessionStorage.clear()
})

describe('LayerBrowser — the groups (DP-C2)', () => {
  it('heads each topic with the taxonomy\'s words and its count, in reading order', () => {
    const w = browser()
    expect(groupNames(w)).toEqual(['People · 1', 'Water · 2', 'Network · 1'])
  })

  it('starts collapsed, so the panel is the size of its own headings', () => {
    const w = browser()
    expect(w.findAll('[data-testid="layer-browser-row"]')).toHaveLength(0)
    expect(w.get('[data-testid="layer-browser-group"]').attributes('aria-expanded')).toBe('false')
  })

  it('opens a group on a press, and says what belongs under it', async () => {
    const w = browser()
    const water = w.findAll('[data-testid="layer-browser-group"]')[1]
    await water.trigger('click')
    expect(water.attributes('aria-expanded')).toBe('true')
    expect(w.get('[data-testid="layer-browser-group-note"]').text()).toContain('drinking water')
    expect(w.findAll('[data-testid="layer-browser-row"]').map(r => r.text())).toHaveLength(1)
    expect(w.text()).toContain('Drinking water systems')
  })

  it('opens the group holding a selected layer on mount, and only that one', () => {
    const w = browser({ selected: ['pct_Black'] })
    expect(openGroups(w)).toEqual(['People'])
  })

  it('nests a dataset\'s measures behind their own disclosure (DW-1)', async () => {
    const w = browser()
    await w.findAll('[data-testid="layer-browser-group"]')[1].trigger('click')
    const disclosure = w.get('[data-testid="layer-browser-measures-internal-water"]')
    expect(disclosure.text()).toBe('1 measure')
    expect(w.find('[data-testid="layer-browser-measure"]').exists()).toBe(false)
    await disclosure.trigger('click')
    expect(w.get('[data-testid="layer-browser-measure"]').text()).toContain('Violations per 10k')
  })

  it('leaves a saved view out of the list and out of every count (DP-C5)', () => {
    const w = browser()
    expect(w.text()).not.toContain('Target index')
    expect(w.get('[data-testid="layer-browser-summary"]').text()).toBe('4 layers in 3 topics')
  })
})

describe('LayerBrowser — search (DP-C2)', () => {
  it('finds a layer by name and opens what it found', async () => {
    const w = browser()
    await w.get('[data-testid="layer-browser-search"]').setValue('drinking')
    expect(groupNames(w)).toEqual(['Water · 2'])
    expect(w.get('[data-testid="layer-browser-group"]').attributes('aria-expanded')).toBe('true')
    expect(w.text()).toContain('Drinking water systems')
  })

  it('finds a measure by its unit and brings its dataset in as context', async () => {
    const w = browser()
    await w.get('[data-testid="layer-browser-search"]').setValue('violations')
    expect(w.get('[data-testid="layer-browser-row"]').classes()).toContain('lb-row--context')
    expect(w.get('[data-testid="layer-browser-measure"]').text()).toContain('Violations per 10k')
  })

  it('finds a topic\'s layers by the topic\'s own plain words', async () => {
    const w = browser()
    await w.get('[data-testid="layer-browser-search"]').setValue('people')
    expect(groupNames(w)).toEqual(['People · 1'])
  })

  it('says what to try instead when nothing matches', async () => {
    const w = browser()
    await w.get('[data-testid="layer-browser-search"]').setValue('wetland')
    expect(w.find('[data-testid="layer-browser-groups"]').exists()).toBe(false)
    expect(w.get('[data-testid="layer-browser-empty"]').text()).toBe(
      'No layers mention “wetland”. Try the Water group.',
    )
  })

  it('puts the panel back the way the reader left it when the search clears', async () => {
    const w = browser()
    const search = w.get('[data-testid="layer-browser-search"]')
    await search.setValue('drinking')
    await search.setValue('')
    expect(groupNames(w)).toEqual(['People · 1', 'Water · 2', 'Network · 1'])
    expect(openGroups(w)).toEqual([])
  })
})

describe('LayerBrowser — the chips (DP-C2)', () => {
  it('offers only the geometries and vintages present, with counts', () => {
    const w = browser()
    expect(w.findAll('[data-testid="layer-browser-geometry"]').map(c => c.text())).toEqual([
      'County 3',
      'Points 1',
    ])
    expect(w.findAll('[data-testid="layer-browser-vintage"]').map(c => c.text())).toEqual([
      '2026 1',
      '2024 2',
      '2020–2023 1',
    ])
  })

  it('narrows to one geometry, and says how many of how many are left', async () => {
    const w = browser()
    await w.findAll('[data-testid="layer-browser-geometry"]')[1].trigger('click')
    expect(groupNames(w)).toEqual(['Network · 1'])
    expect(w.get('[data-testid="layer-browser-summary"]').text()).toBe('1 of 4 layers')
  })

  it('keeps the public layers inside their topic groups rather than in a list of their own', async () => {
    const w = browser()
    const toggle = w.get('[data-testid="layer-browser-public"]')
    expect(toggle.text()).toContain('Public map')
    await toggle.trigger('click')
    expect(toggle.attributes('aria-pressed')).toBe('true')
    expect(groupNames(w)).toEqual(['People · 1'])
  })

  it('offers no "Public map" toggle on a surface where every layer is public', () => {
    const w = browser({ layers: [PUBLIC_BLACK] })
    expect(w.find('[data-testid="layer-browser-public"]').exists()).toBe(false)
  })
})

describe('LayerBrowser — toggle mode', () => {
  it('reflects the selection and emits toggle with the id the host gave it', async () => {
    const w = browser({ selected: ['internal-water'] })
    // The group holding it is already open — that is the mount rule.
    expect(openGroups(w)).toEqual(['Water'])
    const box = w.get('#internal-water')
    expect((box.element as HTMLInputElement).checked).toBe(true)
    await box.trigger('change')
    expect(w.emitted('toggle')).toEqual([['internal-water']])
  })

  it('shows the weight and direction controls only for a row the host says is scored', async () => {
    const scoring = (id: string) =>
      id === 'internal-water'
        ? { weight: 7, direction: 'higher_better', filter: null, range: { min: 0, max: 100 }, unit: '%' }
        : null
    const w = browser({ selected: ['internal-water', 'internal-orgs'], scoring })
    for (const head of w.findAll('[data-testid="layer-browser-group"]')) {
      if (head.attributes('aria-expanded') === 'false') await head.trigger('click')
    }
    expect(w.findAll('input[type="range"]')).toHaveLength(1)
    const slider = w.get('input[type="range"]')
    await slider.setValue('3')
    expect(w.emitted('update-weight')).toEqual([['internal-water', 3]])
  })

  it('offers the Points | By county switch for a drawn layer that has roll-ups (RU-3)', async () => {
    const w = browser({
      rollupRows: { 'internal-orgs': { on: true, view: 'county', rollups: ['internal-orgs~count'] } },
    })
    await w.findAll('[data-testid="layer-browser-group"]')[2].trigger('click')
    expect(w.get('[data-testid="layer-row-view-county"]').attributes('aria-pressed')).toBe('true')
    await w.get('[data-testid="layer-row-view-points"]').trigger('click')
    expect(w.emitted('set-view')).toEqual([['internal-orgs', 'points']])
  })

  it('carries a row\'s on-demand load state, and the way back in (P5-74)', async () => {
    const note = (id: string) => (id === 'internal-orgs' ? ('error' as const) : null)
    const w = browser({ rowNote: note })
    await w.findAll('[data-testid="layer-browser-group"]')[2].trigger('click')
    const retry = w.get('[data-testid="layer-browser-error"]')
    expect(retry.text()).toBe('Could not load — try again')
    await retry.trigger('click')
    expect(w.emitted('retry')).toEqual([['internal-orgs']])
    expect(w.emitted('toggle')).toBeUndefined()
  })
})

describe('LayerBrowser — pick mode', () => {
  it('gives a row a button and no checkbox: a pick leaves the list', async () => {
    const w = browser({ mode: 'pick', pickLabel: 'Add it' })
    await w.findAll('[data-testid="layer-browser-group"]')[1].trigger('click')
    expect(w.find('input[type="checkbox"]').exists()).toBe(false)
    const pick = w.get('[data-testid="layer-browser-pick-internal-water"]')
    expect(pick.text()).toBe('Add it')
    await pick.trigger('click')
    expect(w.emitted('pick')).toEqual([[WATER]])
  })

  /** The contract the set page's Add leans on: picking a measure hands over
   *  its `parent`, so the host can add the measure AND its dataset. */
  it('hands a picked measure over with the dataset it belongs to', async () => {
    const w = browser({ mode: 'pick' })
    await w.findAll('[data-testid="layer-browser-group"]')[1].trigger('click')
    await w.get('[data-testid="layer-browser-measures-internal-water"]').trigger('click')
    await w.get('[data-testid="layer-browser-pick-internal-water~rate"]').trigger('click')
    expect(w.emitted('pick')?.[0][0]).toMatchObject({
      row: { id: 'internal-water~rate' },
      parent: 'internal-water',
    })
  })

  it('offers no Add-to-set on a row whose own button already is the add', async () => {
    const w = browser({ mode: 'pick' })
    await w.findAll('[data-testid="layer-browser-group"]')[1].trigger('click')
    expect(w.find('.layer-row-add').exists()).toBe(false)
  })
})

describe('LayerBrowser — keyboard', () => {
  function focusables(w: ReturnType<typeof browser>): HTMLElement[] {
    const root = w.get('[data-testid="layer-browser-groups"]').element
    return [
      ...root.querySelectorAll<HTMLElement>(
        '.lb-group-head, .lb-row > .layer-row input[type="checkbox"], .lb-pick',
      ),
    ]
  }

  /** A real key press on whatever has focus, so it bubbles to the panel the
   *  way a reader's does — the handler reads `event.target`. */
  async function press(w: ReturnType<typeof browser>, key: string): Promise<void> {
    document.activeElement?.dispatchEvent(
      new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }),
    )
    await w.vm.$nextTick()
  }

  it('walks down from the search box into the headings, and back up into it', async () => {
    const w = browser({}, { attachTo: document.body })
    const search = w.get('[data-testid="layer-browser-search"]')
    await search.trigger('keydown', { key: 'ArrowDown' })
    const items = focusables(w)
    expect(document.activeElement).toBe(items[0])

    await press(w, 'ArrowDown')
    expect(document.activeElement).toBe(items[1])
    await press(w, 'ArrowUp')
    expect(document.activeElement).toBe(items[0])
    await press(w, 'ArrowUp')
    expect(document.activeElement).toBe(search.element)
    w.unmount()
  })

  it('walks over the rows a group has opened, checkboxes included', async () => {
    const w = browser({}, { attachTo: document.body })
    await w.findAll('[data-testid="layer-browser-group"]')[0].trigger('click')
    const items = focusables(w)
    // heading, its row's checkbox, the next heading…
    expect(items.map(e => e.tagName)).toEqual(['BUTTON', 'INPUT', 'BUTTON', 'BUTTON'])
    items[0].focus()
    await press(w, 'ArrowDown')
    expect(document.activeElement).toBe(items[1])
    await press(w, 'End')
    expect(document.activeElement).toBe(items[items.length - 1])
    await press(w, 'Home')
    expect(document.activeElement).toBe(items[0])
    w.unmount()
  })

  /** Space is left to the browser on purpose: a checkbox and a button both
   *  already do the right thing on it, and re-implementing them is how a list
   *  stops behaving like the rest of the page. */
  it('leaves Space to the control it is pressed on', async () => {
    const w = browser({}, { attachTo: document.body })
    await w.findAll('[data-testid="layer-browser-group"]')[0].trigger('click')
    const box = w.get('#pct_Black')
    await box.trigger('change')
    expect(w.emitted('toggle')).toEqual([['pct_Black']])
    w.unmount()
  })

  it('puts the cursor in the search box on "/"', async () => {
    const w = browser({}, { attachTo: document.body })
    const head = w.get('[data-testid="layer-browser-group"]')
    ;(head.element as HTMLElement).focus()
    await head.trigger('keydown', { key: '/' })
    expect(document.activeElement).toBe(w.get('[data-testid="layer-browser-search"]').element)
    w.unmount()
  })
})

describe('LayerBrowser — what it remembers', () => {
  it('keeps each surface\'s open groups for the session, separately', async () => {
    const one = browser({ surface: 'map' })
    await one.findAll('[data-testid="layer-browser-group"]')[1].trigger('click')
    expect(JSON.parse(window.sessionStorage.getItem('blo.layerBrowser.map') ?? '[]')).toEqual(['water'])
    // A second surface opens on its own rule, not the first one's.
    expect(openGroups(browser({ surface: 'pane' }))).toEqual([])
    // Remounting the first restores it.
    one.unmount()
    expect(openGroups(browser({ surface: 'map' }))).toEqual(['Water'])
  })

  /**
   * The manifest lands after the first render on every surface, so a reader
   * who arrived on `?layers=internal-…` has a layer selected whose group
   * does not exist yet. The mount rule keeps applying until they decide
   * something of their own.
   */
  it('opens the group holding a selected layer when the library lands late', async () => {
    const w = browser({ layers: [PUBLIC_BLACK], selected: ['internal-water'] })
    expect(openGroups(w)).toEqual([])

    await w.setProps({ layers: ALL })
    expect(openGroups(w)).toEqual(['Water'])
  })

  it('stops second-guessing the reader the moment they open or close one', async () => {
    const w = browser({ layers: [PUBLIC_BLACK], selected: ['internal-water'] })
    // Their own decision: open People.
    await w.findAll('[data-testid="layer-browser-group"]')[0].trigger('click')
    await w.setProps({ layers: ALL })
    expect(openGroups(w)).toEqual(['People'])
  })

  it('renders fine when session storage cannot be read at all', () => {
    const real = window.sessionStorage.getItem
    window.sessionStorage.getItem = () => {
      throw new Error('blocked')
    }
    try {
      const w = browser({ surface: 'blocked' })
      expect(w.findAll('[data-testid="layer-browser-group"]')).toHaveLength(3)
    } finally {
      window.sessionStorage.getItem = real
    }
  })
})

describe('LayerBrowser — the empty library', () => {
  it('says so, and offers no facets to narrow nothing with', () => {
    const w = browser({ layers: [] })
    expect(w.get('[data-testid="layer-browser-summary"]').text()).toBe('No layers yet.')
    expect(w.get('[data-testid="layer-browser-empty"]').text()).toBe('No layers to show.')
    expect(w.find('[data-testid="layer-browser-facets"]').exists()).toBe(false)
  })
})
