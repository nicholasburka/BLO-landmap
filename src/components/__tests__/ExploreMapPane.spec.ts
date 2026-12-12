import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createRouter, createMemoryHistory } from 'vue-router'
import { stubViewportWidth, restoreViewport } from '@/testing/viewport'

/**
 * "Show on map" that builds a set (P9-12).
 *
 * `MapPane` is stubbed: this is about which layers are offered, that none of
 * them starts on, and that a named selection becomes a working set. The pane
 * itself is P6-14's and has its own tests.
 */

vi.mock('@/components/MapPane.vue', () => ({
  default: {
    name: 'MapPane',
    props: ['layers', 'query', 'data', 'title', 'note', 'testid', 'label'],
    template: '<div data-testid="explore-pane"><slot name="overlay" /></div>',
  },
}))

vi.mock('@/lib/workingSets', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/workingSets')>()
  return { ...actual, createWorkingSet: vi.fn() }
})

vi.mock('@/lib/internalLayers', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/internalLayers')>()
  return { ...actual, sharedManifest: vi.fn() }
})

import { createWorkingSet } from '@/lib/workingSets'
import { sharedManifest, clearInternalLayerCache } from '@/lib/internalLayers'
import ExploreMapPane from '../ExploreMapPane.vue'

const mockedCreate = vi.mocked(createWorkingSet)
const mockedManifest = vi.mocked(sharedManifest)

const router = createRouter({
  history: createMemoryHistory(),
  routes: [
    { path: '/', component: { template: '<div />' } },
    { path: '/library/:slug', component: { template: '<div />' } },
    { path: '/sets/:slug', component: { template: '<div />' } },
  ],
})

beforeEach(async () => {
  stubViewportWidth(1280)
  // DP-C2: the browser remembers which groups a reader opened, per surface
  // and per session — and a test is a session.
  window.sessionStorage.clear()
  clearInternalLayerCache()
  mockedCreate.mockReset()
  mockedManifest.mockReset()
  mockedManifest.mockResolvedValue([
    {
      id: 'internal-sites',
      slug: 'sites',
      name: 'Candidate sites',
      geometry: 'county',
      dataType: 'count',
      unit: '',
      direction: 'higher_better',
      range: { min: 0, max: 10 },
      description: '',
      source: '',
      year: 2026,
      file: null,
      // DP-C1: the subject the browser files it under.
      topic: 'land',
    } as never,
  ])
  await router.push('/')
  await router.isReady()
})

afterEach(() => {
  restoreViewport()
  clearInternalLayerCache()
})

async function mountPane() {
  const w = mount(ExploreMapPane, { global: { plugins: [router] } })
  await flushPromises()
  await flushPromises()
  return w
}

/**
 * DP-C3 placement 4: the picker is `LayerBrowser`, so the layers are behind
 * their topic headings. This is the reader's first press, once per heading —
 * which is also the thing worth having: the flat list of 234 this replaced
 * had no way to find anything in it.
 */
async function openAllGroups(w: ReturnType<typeof mount>): Promise<void> {
  for (const head of w.findAll('[data-testid="layer-browser-group"]')) {
    if (head.attributes('aria-expanded') === 'false') await head.trigger('click')
  }
}

async function rowsOf(w: ReturnType<typeof mount>) {
  await openAllGroups(w)
  return w.findAll('[data-testid="layer-browser-row"]')
}

/**
 * MW-5 moved the "keep this as a working set" form out of this component and
 * into `SaveAsSetControl` (its own spec), so there is one implementation
 * instead of two that can drift. The testids below moved with it:
 * `explore-empty`/`explore-chosen`/`explore-name`/`explore-create`/
 * `explore-why`/`explore-error`/`explore-made` are gone; `save-as-set`,
 * `save-as-set-name`, `save-as-set-save`, `save-as-set-error` and
 * `save-as-set-done` are `SaveAsSetControl`'s own, asserted here only where
 * this host's OWN behaviour depends on them (what is offered, that none of
 * it starts on, that the "Open" link goes to the set and the pane stays
 * put). The control's own states — Cancel, the prefilled name, the exact
 * framing payload — are `SaveAsSetControl.spec.ts`'s job, not this file's.
 */
describe('exploring every layer', () => {
  it('offers the library’s layers and the public map’s, by subject, with none of them on', async () => {
    const w = await mountPane()
    // Every group collapsed, with its count — a browser, not a list of 234.
    expect(w.findAll('[data-testid="layer-browser-row"]')).toHaveLength(0)
    expect(w.findAll('.lb-group-name').map(el => el.text())).toEqual([
      'People',
      'Jobs and income',
      'Housing',
      'Equity',
      'Getting to work',
      'Health',
      'Land',
    ])
    const rows = await rowsOf(w)
    expect(rows.length).toBeGreaterThan(5)
    // The library's own under its own subject — the reason somebody is here
    // and not on `/`.
    expect(rows.some(r => r.text().includes('Candidate sites'))).toBe(true)
    // A picker that pre-selects has made the choice the reader came to make.
    expect(w.findAll('[data-testid="layer-browser-row"] input:checked')).toHaveLength(0)
    // Nothing switched on, so SaveAsSetControl's own button is disabled.
    expect((w.get('[data-testid="save-as-set"]').element as HTMLButtonElement).disabled).toBe(true)
    expect(w.find('[data-testid="save-as-set-name"]').exists()).toBe(false)
  })

  it('offers nothing to save until a layer is switched on', async () => {
    const w = await mountPane()
    await openAllGroups(w)
    await w.get('#internal-sites').setValue(true)
    expect((w.get('[data-testid="save-as-set"]').element as HTMLButtonElement).disabled).toBe(false)
    // SaveAsSetControl prefills the name from what is now switched on.
    await w.get('[data-testid="save-as-set"]').trigger('click')
    expect((w.get('[data-testid="save-as-set-name"]').element as HTMLInputElement).value).toBe('Candidate sites')
  })

  it('turns what is switched on into a working set, with a framing that round-trips it', async () => {
    mockedCreate.mockResolvedValue({ slug: 'sites-and-burden', name: 'Sites and burden' })
    const w = await mountPane()
    await openAllGroups(w)
    await w.get('#internal-sites').setValue(true)
    await w.get('[data-testid="save-as-set"]').trigger('click')
    await w.get('[data-testid="save-as-set-name"]').setValue('Sites and burden')
    await w.get('[data-testid="save-as-set-form"]').trigger('submit')
    await flushPromises()

    expect(mockedCreate).toHaveBeenCalledWith({
      name: 'Sites and burden',
      layers: ['internal-sites'],
      framing: {
        layers: [{ layerId: 'internal-sites', weight: 5, direction: 'higher_better' }],
        filters: [],
        limit: null,
        regionStates: [],
        pointLayers: [],
        siteLayers: [],
        viewport: null,
        focus: null,
      },
    })
    // The set is the point, so the way into it — its own workspace, not its
    // library entry — is the answer. The pane stays open: no navigation.
    const made = w.get('[data-testid="save-as-set-done"]')
    expect(made.text()).toContain('Sites and burden')
    expect(made.get('a').attributes('href')).toBe('/sets/sites-and-burden')
    expect(w.find('[data-testid="explore-pane"]').exists()).toBe(true)
  })

  it('keeps the draft when the set cannot be made', async () => {
    mockedCreate.mockRejectedValue(new Error('A set called that already exists.'))
    const w = await mountPane()
    await openAllGroups(w)
    await w.get('#internal-sites').setValue(true)
    await w.get('[data-testid="save-as-set"]').trigger('click')
    await w.get('[data-testid="save-as-set-name"]').setValue('Taken')
    await w.get('[data-testid="save-as-set-form"]').trigger('submit')
    await flushPromises()

    expect(w.get('[data-testid="save-as-set-error"]').text()).toContain('already exists')
    // Losing the layers somebody just picked because the name clashed would
    // make them do the whole job again.
    expect(w.findAll('[data-testid="layer-browser-row"] input:checked')).toHaveLength(1)
    expect((w.get('[data-testid="save-as-set-name"]').element as HTMLInputElement).value).toBe('Taken')
  })

  it('offers the old link instead when there is no room for a map', async () => {
    restoreViewport()
    stubViewportWidth(600)
    const w = await mountPane()
    expect(w.find('[data-testid="explore-pane"]').exists()).toBe(false)
    expect(w.get('[data-testid="explore-too-narrow"]').get('a').attributes('href')).toBe('/')
  })
})
