import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createRouter, createMemoryHistory } from 'vue-router'

/**
 * MW-5: "Save as working set", from inside a map pane.
 *
 * This is the one implementation `PaneLens` mounts and `ExploreMapPane` now
 * hosts too — see each of their own specs for how they wire it up. Here it is
 * tested against a real `useMapState()`, the same way `PaneLens.spec.ts` is,
 * so "what is drawn" can never drift between the two components reading it.
 */

vi.mock('@/lib/apiBase', () => ({
  internalFetch: vi.fn(),
  setInternalCsrfToken: vi.fn(),
  API_URL: '',
}))

vi.mock('@/lib/workingSets', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/workingSets')>()
  return { ...actual, createWorkingSet: vi.fn() }
})

import SaveAsSetControl from '../SaveAsSetControl.vue'
import { createWorkingSet } from '@/lib/workingSets'
import { useMapState, type MapState } from '@/composables/useMapState'
import { featureLayersFrom, type InternalLayerManifestEntry } from '@/lib/internalLayers'

const mockedCreate = vi.mocked(createWorkingSet)

const ENTRY: InternalLayerManifestEntry = {
  id: 'internal-sites',
  slug: 'sites',
  name: 'Data centers (FracTracker)',
  geometry: 'point',
  dataType: 'count',
  unit: '',
  direction: 'higher_better',
  range: null,
  description: '',
  source: 'FracTracker',
  year: 2026,
  file: 'sites.csv',
  color: '#ff6b1c',
  popupFields: [],
  bbox: null,
  updatedAt: null,
}

function withPointLayer(state: MapState): void {
  state.layers.pointDefinitions.value = featureLayersFrom([ENTRY])
}

const router = createRouter({
  history: createMemoryHistory(),
  routes: [
    { path: '/', component: { template: '<div />' } },
    { path: '/sets/:slug', component: { template: '<div />' } },
  ],
})

let state: MapState

beforeEach(async () => {
  mockedCreate.mockReset()
  state = useMapState()
  await router.push('/')
  await router.isReady()
})

function control() {
  return mount(SaveAsSetControl, {
    props: { layers: state.layers, query: state.query },
    global: { plugins: [router] },
  })
}

describe('SaveAsSetControl — the button and what it offers to save (MW-5)', () => {
  it('disables the button when nothing is drawn at all', async () => {
    state.layers.demographic.value = []
    state.layers.diversityChoropleth.value = false
    const w = control()
    await flushPromises()
    expect((w.get('[data-testid="save-as-set"]').element as HTMLButtonElement).disabled).toBe(true)
  })

  it('enables the button once the default index is drawn, and prefills its name', async () => {
    const w = control()
    expect((w.get('[data-testid="save-as-set"]').element as HTMLButtonElement).disabled).toBe(false)
    await w.get('[data-testid="save-as-set"]').trigger('click')
    expect((w.get('[data-testid="save-as-set-name"]').element as HTMLInputElement).value).toBe(
      'BLO Livability Index',
    )
  })

  it('prefills from a point layer\'s own name — the bare point-only pane (MW-4)', async () => {
    state.layers.demographic.value = []
    state.layers.diversityChoropleth.value = false
    withPointLayer(state)
    state.toggleInternalFeatureLayer('internal-sites')
    const w = control()
    await w.get('[data-testid="save-as-set"]').trigger('click')
    expect((w.get('[data-testid="save-as-set-name"]').element as HTMLInputElement).value).toBe(
      'Data centers (FracTracker)',
    )
  })

  it('joins more than one drawn name with a middot', async () => {
    withPointLayer(state)
    state.toggleInternalFeatureLayer('internal-sites')
    const w = control()
    await w.get('[data-testid="save-as-set"]').trigger('click')
    expect((w.get('[data-testid="save-as-set-name"]').element as HTMLInputElement).value).toBe(
      'BLO Livability Index · Data centers (FracTracker)',
    )
  })

  it('will not save with a blank name', async () => {
    const w = control()
    await w.get('[data-testid="save-as-set"]').trigger('click')
    await w.get('[data-testid="save-as-set-name"]').setValue('')
    expect((w.get('[data-testid="save-as-set-save"]').element as HTMLButtonElement).disabled).toBe(true)
  })

  it('cancel drops back to the button, and reopening prefills fresh', async () => {
    const w = control()
    await w.get('[data-testid="save-as-set"]').trigger('click')
    await w.get('[data-testid="save-as-set-name"]').setValue('Something else entirely')
    await w.get('[data-testid="save-as-set-cancel"]').trigger('click')
    expect(w.find('[data-testid="save-as-set-name"]').exists()).toBe(false)
    expect(w.find('[data-testid="save-as-set"]').exists()).toBe(true)

    await w.get('[data-testid="save-as-set"]').trigger('click')
    expect((w.get('[data-testid="save-as-set-name"]').element as HTMLInputElement).value).toBe(
      'BLO Livability Index',
    )
  })

  it('is written in the .blo-act vocabulary — the form’s Save is filled, and the button that opens it only where it is the main job', async () => {
    const w = control()
    expect(w.get('[data-testid="save-as-set"]').text()).toBe('Save as a private set')
    expect(w.get('[data-testid="save-as-set"]').classes()).toEqual(['blo-act'])
    await w.setProps({ primary: true })
    expect(w.get('[data-testid="save-as-set"]').classes()).toEqual(['blo-act', 'blo-act--write'])
    await w.get('[data-testid="save-as-set"]').trigger('click')
    expect(w.get('[data-testid="save-as-set-save"]').classes()).toEqual(['blo-act', 'blo-act--write'])
    expect(w.get('[data-testid="save-as-set-cancel"]').classes()).toEqual(['blo-act'])
  })
})

describe('SaveAsSetControl — saving (MW-5)', () => {
  it('saves every drawn id, the live weights, the viewport and the focus it was handed', async () => {
    mockedCreate.mockResolvedValue({ slug: 'data-centers-near-memphis', name: 'Data centers near Memphis' })
    withPointLayer(state)
    state.toggleInternalFeatureLayer('internal-sites')
    state.layers.definitions.contamination[0].visible = true
    state.layers.viewport.value = { center: [-90.1, 35.2], zoom: 8.5 }
    state.query.regionStates.value = ['TN']

    const w = mount(SaveAsSetControl, {
      props: { layers: state.layers, query: state.query, focus: { layerId: 'internal-sites', label: 'Memphis DC-1' } },
      global: { plugins: [router] },
    })
    await w.get('[data-testid="save-as-set"]').trigger('click')
    await w.get('[data-testid="save-as-set-name"]').setValue('Data centers near Memphis')
    await w.get('[data-testid="save-as-set-form"]').trigger('submit')
    await flushPromises()

    expect(mockedCreate).toHaveBeenCalledTimes(1)
    const [input] = mockedCreate.mock.calls[0]
    expect(input.name).toBe('Data centers near Memphis')
    expect(input.layers).toEqual(['combined_scores_v2', 'internal-sites', 'acres_brownfields'])
    expect(input.framing?.layers).toEqual([{ layerId: 'combined_scores_v2', weight: 5, direction: 'higher_better' }])
    expect(input.framing?.pointLayers).toEqual([{ id: 'internal-sites', name: 'Data centers (FracTracker)' }])
    expect(input.framing?.siteLayers).toEqual(['acres_brownfields'])
    expect(input.framing?.viewport).toEqual({ center: [-90.1, 35.2], zoom: 8.5 })
    expect(input.framing?.regionStates).toEqual(['TN'])
    expect(input.framing?.focus).toEqual({ layerId: 'internal-sites', label: 'Memphis DC-1' })
  })

  it('carries a selected layer\'s own live weight and direction, not a guessed one', async () => {
    mockedCreate.mockResolvedValue({ slug: 'x', name: 'x' })
    state.toggleEconomicLayer('avg_weekly_wage')
    state.updateLayerWeight('avg_weekly_wage', 8)
    state.updateLayerDirection('avg_weekly_wage', 'lower_better')
    const w = control()
    await w.get('[data-testid="save-as-set"]').trigger('click')
    await w.get('[data-testid="save-as-set-form"]').trigger('submit')
    await flushPromises()

    const [input] = mockedCreate.mock.calls[0]
    expect(input.framing?.layers).toEqual(
      expect.arrayContaining([{ layerId: 'avg_weekly_wage', weight: 8, direction: 'lower_better' }]),
    )
  })

  it('saves a bare point-only framing with nothing scored (MW-4) — no index, no weighted layer at all', async () => {
    mockedCreate.mockResolvedValue({ slug: 'sites-only', name: 'Sites only' })
    state.layers.demographic.value = []
    state.layers.diversityChoropleth.value = false
    withPointLayer(state)
    state.toggleInternalFeatureLayer('internal-sites')
    const w = control()
    await w.get('[data-testid="save-as-set"]').trigger('click')
    await w.get('[data-testid="save-as-set-form"]').trigger('submit')
    await flushPromises()

    const [input] = mockedCreate.mock.calls[0]
    expect(input.layers).toEqual(['internal-sites'])
    expect(input.framing?.layers).toEqual([])
  })

  it('shows Saved with a link to the set\'s own workspace, and stays on the page', async () => {
    mockedCreate.mockResolvedValue({ slug: 'memphis-dc', name: 'Memphis data centers' })
    const w = control()
    await w.get('[data-testid="save-as-set"]').trigger('click')
    await w.get('[data-testid="save-as-set-form"]').trigger('submit')
    await flushPromises()

    const done = w.get('[data-testid="save-as-set-done"]')
    expect(done.text()).toContain('Saved')
    expect(done.text()).toContain('Memphis data centers')
    expect(done.get('a').attributes('href')).toBe('/sets/memphis-dc')
    expect(w.find('[data-testid="save-as-set-name"]').exists()).toBe(false)
  })

  it('shows a role=alert error and keeps the draft when the save fails', async () => {
    mockedCreate.mockRejectedValue(new Error('A set called that already exists.'))
    const w = control()
    await w.get('[data-testid="save-as-set"]').trigger('click')
    await w.get('[data-testid="save-as-set-name"]').setValue('Taken')
    await w.get('[data-testid="save-as-set-form"]').trigger('submit')
    await flushPromises()

    const err = w.get('[data-testid="save-as-set-error"]')
    expect(err.attributes('role')).toBe('alert')
    expect(err.text()).toContain('already exists')
    expect((w.get('[data-testid="save-as-set-name"]').element as HTMLInputElement).value).toBe('Taken')
  })
})
