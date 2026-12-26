import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { mount, flushPromises } from '@vue/test-utils'

/**
 * "Add to <set>", wherever a thing appears (DP-B5).
 *
 * The one control the ticket puts in six places, so this is where its four
 * states and its one feedback line are pinned. Only the routes are faked —
 * which words appear, what gets sent, and the "In this set ✓" answer are the
 * real component and the real `useCurrentSet`.
 */

vi.mock('@/lib/workingSets', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/workingSets')>()),
  fetchProfilePrefs: vi.fn(),
  fetchWorkingSetRows: vi.fn(),
  setCurrentSet: vi.fn(),
  clearCurrentSet: vi.fn(),
  updateWorkingSet: vi.fn(),
  createWorkingSet: vi.fn(),
}))

const userRef = ref<{ username: string; role: 'admin' | 'internal' } | null>({
  username: 'maria',
  role: 'internal',
})
vi.mock('@/composables/useAuth', () => ({
  useAuth: () => ({ internalUser: userRef }),
  registerLogoutHook: vi.fn(),
}))

import {
  fetchProfilePrefs,
  fetchWorkingSetRows,
  setCurrentSet,
  updateWorkingSet,
  type WorkingSetRow,
} from '@/lib/workingSets'
import { resetCurrentSetForTests, useCurrentSet } from '@/composables/useCurrentSet'
import AddToSetControl from '../AddToSetControl.vue'

const mockedPrefs = vi.mocked(fetchProfilePrefs)
const mockedRows = vi.mocked(fetchWorkingSetRows)
const mockedChoose = vi.mocked(setCurrentSet)
const mockedUpdate = vi.mocked(updateWorkingSet)

function row(over: Partial<WorkingSetRow> = {}): WorkingSetRow {
  return {
    slug: 'infrastructure-access',
    name: 'Infrastructure access',
    purpose: '',
    description: '',
    datasets: [],
    layers: [],
    sites: null,
    derivedCount: 0,
    savedBy: 'maria',
    savedAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-10T00:00:00.000Z',
    views: [],
    status: 'draft',
    owner: 'maria',
    ...over,
  } as WorkingSetRow
}

beforeEach(() => {
  vi.clearAllMocks()
  resetCurrentSetForTests()
  userRef.value = { username: 'maria', role: 'internal' }
  mockedPrefs.mockResolvedValue({ currentSet: 'infrastructure-access' })
  mockedRows.mockResolvedValue([row()])
  mockedChoose.mockResolvedValue('saved')
  mockedUpdate.mockResolvedValue(row())
})

/** The bar is what loads the session's state; a control on its own has to be
 *  given the same start, so these mount it after one `load()`. */
async function control(props: Record<string, unknown> = {}) {
  await useCurrentSet().load()
  const w = mount(AddToSetControl, { props })
  await flushPromises()
  return w
}

describe('with a current set', () => {
  it('names the set it would add to', async () => {
    const w = await control({ datasets: ['drinking-water'], datasetNames: ['Drinking water'] })
    expect(w.get('[data-testid="add-to-set-add"]').text()).toBe('Add to Infrastructure access')
  })

  it('takes a shorter label for a row with no width for a name', async () => {
    const w = await control({ layers: ['pct_Black'], label: 'Add' })
    expect(w.get('[data-testid="add-to-set-add"]').text()).toBe('Add')
  })

  it('adds, then says what happened IN THE PLACE THE CONTROL WAS', async () => {
    mockedUpdate.mockResolvedValue({
      ...row({ datasets: ['drinking-water'] }),
      adoptedLayers: ['internal-drinking-water'],
    })
    const w = await control({ datasets: ['drinking-water'], datasetNames: ['Drinking water'] })
    await w.get('[data-testid="add-to-set-add"]').trigger('click')
    await flushPromises()
    const done = w.get('[data-testid="add-to-set-done"]')
    expect(done.text()).toBe('Added Drinking water · its layer is on the map')
    expect(done.attributes('role')).toBe('status')
    // The control is gone: it has been answered.
    expect(w.find('[data-testid="add-to-set-add"]').exists()).toBe(false)
  })

  it('says "In this set ✓" for something already there, rather than hiding', async () => {
    mockedRows.mockResolvedValue([row({ datasets: ['drinking-water'] })])
    const w = await control({ datasets: ['drinking-water'], datasetNames: ['Drinking water'] })
    expect(w.get('[data-testid="add-to-set-in"]').text()).toBe('In this set ✓')
    expect(w.find('[data-testid="add-to-set-add"]').exists()).toBe(false)
  })

  it('a measure is only "in" once BOTH it and its dataset are', async () => {
    mockedRows.mockResolvedValue([row({ layers: ['internal-hospitals~count'], datasets: [] })])
    const w = await control({ layers: ['internal-hospitals~count'], datasets: ['hospitals'] })
    // The layer is there, the dataset is not: there is still something to do.
    expect(w.find('[data-testid="add-to-set-add"]').exists()).toBe(true)
  })

  it('sends the layer AND its parent dataset for a `~measure`', async () => {
    const w = await control({
      layers: ['internal-hospitals~count'],
      layerNames: ['Hospitals per county'],
    })
    await w.get('[data-testid="add-to-set-add"]').trigger('click')
    await flushPromises()
    expect(mockedUpdate).toHaveBeenCalledWith('infrastructure-access', {
      layers: ['internal-hospitals~count'],
      datasets: ['hospitals'],
    })
  })

  it('says a refusal out loud, as an alert', async () => {
    mockedUpdate.mockRejectedValue(new Error('That set could not be saved.'))
    const w = await control({ datasets: ['drinking-water'], datasetNames: ['Drinking water'] })
    await w.get('[data-testid="add-to-set-add"]').trigger('click')
    await flushPromises()
    const error = w.get('[data-testid="add-to-set-error"]')
    expect(error.attributes('role')).toBe('alert')
    expect(error.text()).toContain('could not be saved')
  })
})

describe('with no current set', () => {
  beforeEach(() => {
    mockedPrefs.mockResolvedValue({ currentSet: null })
  })

  it('reads "Add to a set ▾" and opens the picker instead of adding', async () => {
    const w = await control({ datasets: ['drinking-water'], datasetNames: ['Drinking water'] })
    const pick = w.get('[data-testid="add-to-set-pick"]')
    expect(pick.text()).toBe('Add to a set ▾')
    await pick.trigger('click')
    expect(useCurrentSet().pickerOpen.value).toBe(true)
    expect(mockedUpdate).not.toHaveBeenCalled()
  })

  it('the add waits on the choice, and runs once a set is chosen', async () => {
    const w = await control({ datasets: ['drinking-water'], datasetNames: ['Drinking water'] })
    await w.get('[data-testid="add-to-set-pick"]').trigger('click')
    await useCurrentSet().choose('infrastructure-access')
    await flushPromises()
    expect(mockedUpdate).toHaveBeenCalledWith('infrastructure-access', {
      datasets: ['drinking-water'],
    })
    expect(w.get('[data-testid="add-to-set-done"]').text()).toBe('Added Drinking water')
  })

  it('is bordered unless the caller says it is the one main Add', async () => {
    const plain = await control({ datasets: ['drinking-water'] })
    expect(plain.get('button').classes()).not.toContain('blo-act--write')
    const main = await control({ datasets: ['drinking-water'], primary: true })
    expect(main.get('button').classes()).toContain('blo-act--write')
  })

  it('`requireSet` draws NOTHING — a list of thirty rows is not thirty pickers', async () => {
    const w = await control({ layers: ['pct_Black'], requireSet: true, label: 'Add' })
    expect(w.element.querySelector('*')).toBeNull()
  })
})

describe('who sees it', () => {
  it('nothing at all for a reader with no session', async () => {
    userRef.value = null
    const w = await control({ datasets: ['drinking-water'] })
    expect(w.element.querySelector('*')).toBeNull()
  })
})
