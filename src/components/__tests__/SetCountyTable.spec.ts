import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createRouter, createMemoryHistory, type Router } from 'vue-router'

/**
 * The county table, alive (DP-A4).
 *
 * What the live walkthrough found: 3,233 rows of numbers with no handler on
 * any of them (`<tr data-testid="county-row">`, nothing else), a column's own
 * controls rendering only under the Map tab, a silent 250-row cap, and a
 * Download CSV that took the 250 on screen with no word about which set they
 * came off.
 *
 * Nothing is faked but the county NAME lookup, which is a static JSON file the
 * browser fetches. Every number here is handed in, because that is the whole
 * design of this table: it computes nothing and fetches nothing (P11-5).
 */
vi.mock('@/lib/countyLookup', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/countyLookup')>()
  return { ...actual, getCountyByGeoId: vi.fn() }
})

import { getCountyByGeoId } from '@/lib/countyLookup'
import SetCountyTable, { type SetColumnControls } from '../SetCountyTable.vue'
import SetCountyDrawer from '../SetCountyDrawer.vue'
import type { DerivedColumn } from '@/lib/workingSets'

const NAMES: Record<string, { geoId: string; name: string; baseName: string; stateName: string; stateAbbr: string }> = {
  '47157': { geoId: '47157', name: 'Shelby County', baseName: 'Shelby', stateName: 'Tennessee', stateAbbr: 'TN' },
  '28033': { geoId: '28033', name: 'DeSoto County', baseName: 'DeSoto', stateName: 'Mississippi', stateAbbr: 'MS' },
  '13121': { geoId: '13121', name: 'Fulton County', baseName: 'Fulton', stateName: 'Georgia', stateAbbr: 'GA' },
}

/** The set's one derived column — a composite, so it is also a layer and so
 *  every control the panel can hold is in play. */
const INDEX: DerivedColumn = {
  id: 'flood-risk',
  label: 'Flood risk index',
  unit: 'index',
  method: 'Weighted: FEMA claims 7, elevation 3',
  computedAt: '2026-12-01T09:00:00.000Z',
  values: { '47157': 62.5, '28033': 11 },
  rows: 2,
  storedAt: 'manifest',
  type: 'composite',
  by: 'maria',
  freshness: 'stale',
  staleNote: '“fema-claims” has changed since this ran.',
  inputs: [],
  rerun: {
    type: 'composite',
    terms: [
      { layer: 'internal-fema-claims', weight: 7, direction: 'lower_better' },
      { layer: 'internal-elevation', weight: 3, direction: 'higher_better' },
    ],
  },
  layerId: 'internal-memphis-redevelopment~flood-risk',
}

const LAYERS = [{ id: 'internal-hospitals~count', name: 'Hospitals per county' }]

/** 14 in Fulton, a counted 0 in DeSoto, and nothing at all for Shelby —
 *  blank and zero are different facts (RU-2). */
const LAYER_VALUES: Record<string, number> = { '13121': 14, '28033': 0 }

function controls(over: Partial<SetColumnControls> = {}): SetColumnControls {
  return {
    canRerun: true,
    rerunning: false,
    layerId: INDEX.layerId,
    drawing: false,
    canWeigh: true,
    isIndex: true,
    weighing: false,
    opening: false,
    busy: false,
    ...over,
  }
}

let router: Router

async function mountTable(props: Record<string, unknown> = {}) {
  router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: { template: '<div />' } },
      { path: '/place', component: { template: '<div />' } },
      { path: '/sets/:slug', component: { template: '<div />' } },
    ],
  })
  await router.push('/')
  await router.isReady()
  return mount(SetCountyTable, {
    props: {
      layers: LAYERS,
      columns: [INDEX],
      valuesFor: (id: string) => (id === LAYERS[0].id ? { values: LAYER_VALUES } : { values: {} }),
      universe: ['47157', '28033', '13121'],
      setName: 'Memphis redevelopment',
      setSlug: 'memphis-redevelopment',
      controlsFor: () => controls(),
      ...props,
    },
    global: { plugins: [router] },
  })
}

function rowTexts(w: VueWrapper): string[] {
  return w.findAll('[data-testid="county-row"]').map(r => r.text())
}

beforeEach(() => {
  vi.mocked(getCountyByGeoId).mockImplementation((geoId: string) => NAMES[geoId] as never)
})

afterEach(() => {
  vi.restoreAllMocks()
})

// --- The row is the control --------------------------------------------------

describe('a row opens its county (DP-A4)', () => {
  it('opens the county with EVERY column’s value, blanks included', async () => {
    const w = await mountTable()
    expect(w.findComponent(SetCountyDrawer).exists()).toBe(false)

    const shelby = w.findAll('[data-testid="county-row"]').find(r => r.text().includes('Shelby'))!
    await shelby.trigger('click')

    const drawer = w.getComponent(SetCountyDrawer)
    expect(drawer.props('geoId')).toBe('47157')
    expect(w.get('[data-testid="set-county-drawer-name"]').text()).toBe('Shelby County, TN')
    // The derived column's number…
    expect(w.get('[data-testid="set-county-cell-flood-risk"]').text()).toBe('62.5')
    // …and the layer column Shelby has no number for. A blank stays `—` on
    // screen: "nobody recorded this" is not "none of it" (RU-2).
    expect(w.get('[data-testid="set-county-cell-internal-hospitals~count"]').text()).toBe('—')
  })

  it('offers the place report scoped to the set, and a Show on map', async () => {
    const w = await mountTable()
    await w.findAll('[data-testid="county-row"]').find(r => r.text().includes('Shelby'))!.trigger('click')

    const place = w.get('[data-testid="set-county-place"]')
    expect(place.element.tagName).toBe('A')
    expect(place.attributes('href')).toBe('/place?geoid=47157&set=memphis-redevelopment')

    await w.get('[data-testid="set-county-show-on-map"]').trigger('click')
    expect(w.emitted('show-on-map')).toEqual([['47157']])
  })

  it('asks before the place report, then carries the set and the way back to this tab (RF-3)', async () => {
    const w = await mountTable()
    await router.push('/sets/memphis-redevelopment?tab=counties')
    await w.findAll('[data-testid="county-row"]').find(r => r.text().includes('Shelby'))!.trigger('click')
    await w.get('[data-testid="set-county-place"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/sets/memphis-redevelopment')
    expect(document.querySelector('[data-testid="leave-place"]')?.textContent).toContain('Shelby County, TN')

    document.querySelector<HTMLElement>('[data-testid="leave-place-continue"]')!.click()
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/place')
    expect(router.currentRoute.value.query).toMatchObject({
      geoid: '47157',
      set: 'memphis-redevelopment',
      from: '/sets/memphis-redevelopment?tab=counties',
    })
  })

  it('walks Previous and Next by the CURRENT sort', async () => {
    const w = await mountTable()
    // Highest flood risk first: Shelby 62.5, DeSoto 11, Fulton blank (last).
    await w.get('[data-testid="county-sort-flood-risk"]').trigger('click')
    await w.findAll('[data-testid="county-row"]')[0].trigger('click')
    expect(w.getComponent(SetCountyDrawer).props('geoId')).toBe('47157')
    expect(w.get('[data-testid="set-county-drawer-position"]').text()).toContain('row 1 of 3')
    expect(w.get('[data-testid="set-county-prev"]').attributes('disabled')).toBeDefined()

    await w.get('[data-testid="set-county-next"]').trigger('click')
    expect(w.getComponent(SetCountyDrawer).props('geoId')).toBe('28033')
    await w.get('[data-testid="set-county-prev"]').trigger('click')
    expect(w.getComponent(SetCountyDrawer).props('geoId')).toBe('47157')
  })

  it('closes, and a second press on the same row closes it too', async () => {
    const w = await mountTable()
    const shelby = w.findAll('[data-testid="county-row"]').find(r => r.text().includes('Shelby'))!
    await shelby.trigger('click')
    await shelby.trigger('click')
    expect(w.findComponent(SetCountyDrawer).exists()).toBe(false)

    await shelby.trigger('click')
    await w.get('[data-testid="set-county-drawer-close"]').trigger('click')
    expect(w.findComponent(SetCountyDrawer).exists()).toBe(false)
  })

  it('opens from the keyboard too — a clickable row owes that', async () => {
    const w = await mountTable()
    const shelby = w.findAll('[data-testid="county-row"]').find(r => r.text().includes('Shelby'))!
    // The name is a real button; the row is only a bigger target for a mouse.
    expect(shelby.attributes('role')).toBeUndefined()
    expect(shelby.attributes('tabindex')).toBeUndefined()
    const name = shelby.get('button[data-testid="county-open"]')
    expect(name.text()).toBe('Shelby County, TN')
    expect(name.attributes('aria-expanded')).toBe('false')
    await name.trigger('click')
    expect(name.attributes('aria-expanded')).toBe('true')
    expect(w.findComponent(SetCountyDrawer).exists()).toBe(true)
  })
})

describe('only the marked places (PP-A4)', () => {
  const RANKED = ['28033', '13121', '47157']
  const order = (w: VueWrapper) => rowTexts(w).map(text => text.match(/DeSoto|Fulton|Shelby/)![0])

  it('opens in rank order, sorts by anything, and says the way back', async () => {
    const w = await mountTable({ ranked: RANKED })
    expect(order(w)).toEqual(['DeSoto', 'Fulton', 'Shelby'])
    expect(w.findAll('[data-testid="county-rank"]').map(c => c.text())).toEqual(['1', '2', '3'])
    expect(w.get('[data-testid="counties-line"]').text()).toContain('by rank')
    expect(w.find('[data-testid="counties-rank-order"]').exists()).toBe(false)

    await w.get('[data-testid="county-sort-flood-risk"]').trigger('click')
    expect(order(w)).toEqual(['Shelby', 'DeSoto', 'Fulton'])
    // Still their rank, whatever the table is sorted by.
    expect(w.findAll('[data-testid="county-rank"]').map(c => c.text())).toEqual(['3', '1', '2'])
    await w.get('[data-testid="counties-rank-order"]').trigger('click')
    expect(order(w)).toEqual(['DeSoto', 'Fulton', 'Shelby'])

    await w.setProps({ ranked: null })
    expect(w.find('[data-testid="county-rank"]').exists()).toBe(false)
    expect(order(w)).toEqual(['DeSoto', 'Fulton', 'Shelby'])
    expect(w.get('[data-testid="counties-line"]').text()).toContain('county name')
  })

  it('says where Save as a dataset went', async () => {
    const w = await mountTable({ ranked: RANKED, canHold: false, holdPaused: true, setStatus: 'published' })
    expect(w.find('[data-testid="counties-hold"]').exists()).toBe(false)
    expect(w.get('[data-testid="counties-hold-why"]').text()).toMatch(/^A dataset saves every county, so that is off/)
  })
})

// --- A column's controls, where its column is --------------------------------

describe('a column’s controls, on its own header (DP-A4)', () => {
  it('offers a derived column everything the Map tab’s row offers', async () => {
    const w = await mountTable()
    expect(w.find('[data-testid="county-col-controls"]').exists()).toBe(false)

    await w.get('[data-testid="county-col-menu-flood-risk"]').trigger('click')
    const panel = w.get('[data-testid="county-col-controls"]')
    expect(panel.text()).toContain('Flood risk index')
    for (const id of ['rerun', 'draw', 'weigh', 'rename', 'remove']) {
      expect(w.find(`[data-testid="county-col-${id}"]`).exists()).toBe(true)
    }
    // One of a row of controls, so not filled: its words say what it changes.
    expect(w.get('[data-testid="county-col-rerun"]').text()).toBe('Update the numbers')
    expect(w.get('[data-testid="county-col-rerun"]').classes()).not.toContain('blo-act--write')
  })

  it('sends each control to the host, by column id', async () => {
    const w = await mountTable()
    await w.get('[data-testid="county-col-menu-flood-risk"]').trigger('click')
    await w.get('[data-testid="county-col-rerun"]').trigger('click')
    await w.get('[data-testid="county-col-weigh"]').trigger('click')
    await w.get('[data-testid="county-col-rename"]').trigger('click')
    await w.get('[data-testid="county-col-draw"]').trigger('click')
    expect(w.emitted('rerun')).toEqual([['flood-risk']])
    expect(w.emitted('weigh')).toEqual([['flood-risk']])
    expect(w.emitted('rename')).toEqual([['flood-risk']])
    expect(w.emitted('draw')).toEqual([[INDEX.layerId]])
  })

  it('asks before removing a column, and keeps it when told to', async () => {
    const w = await mountTable()
    await w.get('[data-testid="county-col-menu-flood-risk"]').trigger('click')
    await w.get('[data-testid="county-col-remove"]').trigger('click')
    expect(w.get('[data-testid="county-col-remove-ask"]').text()).toContain('Remove “Flood risk index” for good?')
    expect(w.emitted('remove-column')).toBeUndefined()

    await w.get('[data-testid="county-col-remove-cancel"]').trigger('click')
    expect(w.emitted('remove-column')).toBeUndefined()

    await w.get('[data-testid="county-col-remove"]').trigger('click')
    await w.get('[data-testid="county-col-remove-confirm"]').trigger('click')
    expect(w.emitted('remove-column')).toEqual([['flood-risk']])
  })

  it('offers a LAYER column the two things a layer can do, and no more', async () => {
    const w = await mountTable()
    await w.get('[data-testid="county-col-menu-internal-hospitals~count"]').trigger('click')
    await w.get('[data-testid="county-col-draw"]').trigger('click')
    await w.get('[data-testid="county-col-look"]').trigger('click')
    expect(w.emitted('draw')).toEqual([['internal-hospitals~count']])
    expect(w.emitted('look-at')).toEqual([['internal-hospitals~count']])
    // A layer is not the set's to rename, remove or weigh.
    for (const id of ['rerun', 'rename', 'remove', 'weigh']) {
      expect(w.find(`[data-testid="county-col-${id}"]`).exists()).toBe(false)
    }
  })

  it('says why rather than offering a dead button when the window is narrow', async () => {
    const w = await mountTable({ controlsFor: () => controls({ canWeigh: false }) })
    await w.get('[data-testid="county-col-menu-flood-risk"]').trigger('click')
    expect(w.find('[data-testid="county-col-weigh"]').exists()).toBe(false)
    expect(w.get('[data-testid="county-col-weigh-why"]').text()).toContain('needs a wider window')
  })

  it('keeps the header’s own job: pressing the NAME still sorts', async () => {
    const w = await mountTable()
    await w.get('[data-testid="county-sort-flood-risk"]').trigger('click')
    expect(w.get('[data-testid="counties-line"]').text()).toContain('highest first')
    // …and did not open the controls instead.
    expect(w.find('[data-testid="county-col-controls"]').exists()).toBe(false)
  })
})

// --- The cap, and the file ---------------------------------------------------

describe('the 250-row cap and the download (DP-A4)', () => {
  /** 300 counties, so the cap is in play. */
  function many(): { layers: typeof LAYERS; columns: DerivedColumn[]; universe: string[]; valuesFor: () => { values: Record<string, number> } } {
    const values: Record<string, number> = {}
    for (let i = 0; i < 300; i++) values[String(10_000 + i)] = i
    return {
      layers: [],
      columns: [{ ...INDEX, values, rows: 300 }],
      universe: Object.keys(values),
      valuesFor: () => ({ values: {} }),
    }
  }

  it('says the cap out loud and lifts it when asked', async () => {
    const w = await mountTable(many())
    expect(rowTexts(w).length).toBe(250)
    expect(w.get('[data-testid="counties-cap"]').text()).toContain('Showing 250 of 300')

    await w.get('[data-testid="counties-show-all"]').trigger('click')
    expect(rowTexts(w).length).toBe(300)
    expect(w.find('[data-testid="counties-cap"]').exists()).toBe(false)
  })

  it('downloads EVERY row with the set and the method in the header', async () => {
    const blobs: string[] = []
    const createObjectURL = vi.fn((blob: Blob) => {
      // jsdom's Blob has no sync text(); read what was handed in instead.
      blobs.push((blob as unknown as { __text?: string }).__text ?? '')
      return 'blob:x'
    })
    vi.stubGlobal('URL', { ...URL, createObjectURL, revokeObjectURL: vi.fn() })
    // Capture the CSV at the source: `Blob` in jsdom will not give it back
    // synchronously, and what this test is about is the bytes.
    const RealBlob = globalThis.Blob
    vi.stubGlobal(
      'Blob',
      class extends RealBlob {
        __text: string
        constructor(parts: BlobPart[], options?: BlobPropertyBag) {
          super(parts, options)
          this.__text = parts.map(String).join('')
        }
      },
    )
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})

    const w = await mountTable(many())
    await w.get('[data-testid="counties-download"]').trigger('click')

    expect(click).toHaveBeenCalled()
    const csv = blobs[0]
    expect(csv).toContain('Memphis redevelopment — what this set says per county')
    expect(csv).toContain('Flood risk index: Weighted: FEMA claims 7, elevation 3')
    // All 300, not the 250 on screen. Above them: the set, the count, the one
    // method sentence, the blank/zero key, a blank line and the header row.
    expect(csv.trimEnd().split('\r\n').length).toBe(300 + 6)

    vi.unstubAllGlobals()
  })
})

// --- What was already true, and stays true -----------------------------------

describe('what the table already got right', () => {
  it('still sorts, and still says what a blank means', async () => {
    const w = await mountTable()
    expect(w.get('[data-testid="counties-key"]').text()).toContain('measured-but-missing')
    await w.get('[data-testid="county-sort-flood-risk"]').trigger('click')
    expect(rowTexts(w)[0]).toContain('Shelby')
    // A county with no number sorts last whichever way the column is read.
    expect(rowTexts(w)[2]).toContain('Fulton')
    await w.get('[data-testid="county-sort-flood-risk"]').trigger('click')
    expect(rowTexts(w)[0]).toContain('DeSoto')
    expect(rowTexts(w)[2]).toContain('Fulton')
  })

  it('still says so when there is nothing to show per county', async () => {
    const w = await mountTable({ layers: [], columns: [], universe: [] })
    expect(w.get('[data-testid="counties-empty"]').text()).toContain('no county layers')
  })
})

// --- DP-D1: holding the table as a dataset -----------------------------------

/**
 * The control's two states, and who sees either.
 *
 * The rule (decided 2026-12-11): holding is offered on a PUBLISHED set only,
 * because a dataset has no private state — so on a draft the control says to
 * publish the set first rather than offering a press that can only refuse.
 */
describe('Save as a dataset for the team, beside Download CSV (DP-D1)', () => {
  it('offers the Write on a published set', async () => {
    const w = await mountTable({ setStatus: 'published', canHold: true })
    const hold = w.get('[data-testid="counties-hold"]')
    expect(hold.text()).toBe('Save as a dataset for the team')
    // A Write, not a Show: it writes a row into the team's library.
    expect(hold.classes()).not.toContain('blo-act--write')
    expect(w.find('[data-testid="counties-hold-publish-first"]').exists()).toBe(false)
    // It sits beside the file, which is the other thing you can do with the
    // whole table.
    expect(w.get('[data-testid="counties-line"]').text()).toContain('Download CSV')
  })

  it('tells a draft to publish first, and sends the reader to the control that does it', async () => {
    const w = await mountTable({ setStatus: 'draft', canHold: true })
    expect(w.find('[data-testid="counties-hold"]').exists()).toBe(false)
    const first = w.get('[data-testid="counties-hold-publish-first"]')
    expect(first.text()).toBe('To save this as a dataset, publish the set first')
    await first.trigger('click')
    expect(w.emitted('publish-first')).toHaveLength(1)
    // And it does not open the form anyway.
    expect(w.find('[data-testid="hold-form"]').exists()).toBe(false)
  })

  it('offers nothing to a reader who may not hold it', async () => {
    const w = await mountTable({ setStatus: 'published', canHold: false })
    expect(w.find('[data-testid="counties-hold"]').exists()).toBe(false)
    expect(w.find('[data-testid="counties-hold-publish-first"]').exists()).toBe(false)
  })

  it('opens the form on the table’s own columns, index first', async () => {
    const w = await mountTable({ setStatus: 'published', canHold: true })
    await w.get('[data-testid="counties-hold"]').trigger('click')
    // `get` throws when it is not there, which is the assertion.
    const form = w.get('[data-testid="hold-form"]')
    // The index is the derived column; the layer column is the roll-up.
    expect(form.findAll('[data-testid^="hold-col-"]').map(c => c.get('.hold-col-name').text())).toEqual([
      'Flood risk index',
      'Hospitals per county',
    ])
    // The sentence counts the counties the chosen columns actually cover —
    // Shelby and DeSoto from the index, Fulton and DeSoto from the layer.
    expect(w.get('[data-testid="hold-summary"]').text()).toContain('3 rows, 2 columns')
    // Cancel puts it away.
    await w.get('[data-testid="hold-cancel"]').trigger('click')
    expect(w.find('[data-testid="hold-form"]').exists()).toBe(false)
  })
})
