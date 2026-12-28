import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { mount, flushPromises } from '@vue/test-utils'
import { createRouter, createMemoryHistory } from 'vue-router'

/**
 * The current-set bar's three states, and their exact words (DP-B5).
 *
 * Only the two routes are faked. **What the bar says is the real component**,
 * because the copy IS the ticket: "Working in Infrastructure access · 6
 * datasets · 7 layers · Open set · Change · Leave set" is the sentence that tells
 * a reader where their next Add is going, and a bar that drifts from it is a
 * bar that lies about it.
 */

vi.mock('@/lib/workingSets', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/workingSets')>()),
  fetchProfilePrefs: vi.fn(),
  fetchWorkingSetRows: vi.fn(),
  setCurrentSet: vi.fn(),
  clearCurrentSet: vi.fn(),
  createWorkingSet: vi.fn(),
  updateWorkingSet: vi.fn(),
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
  clearCurrentSet,
  createWorkingSet,
  fetchProfilePrefs,
  fetchWorkingSetRows,
  setCurrentSet,
  type WorkingSetRow,
} from '@/lib/workingSets'
import { resetCurrentSetForTests } from '@/composables/useCurrentSet'
import CurrentSetBar, { type StartFromThisPage } from '../CurrentSetBar.vue'

const mockedPrefs = vi.mocked(fetchProfilePrefs)
const mockedRows = vi.mocked(fetchWorkingSetRows)
const mockedChoose = vi.mocked(setCurrentSet)
const mockedClear = vi.mocked(clearCurrentSet)
const mockedCreate = vi.mocked(createWorkingSet)

function row(over: Partial<WorkingSetRow> = {}): WorkingSetRow {
  return {
    slug: 'infrastructure-access',
    name: 'Infrastructure access',
    purpose: 'What bears on siting',
    description: '',
    datasets: ['a', 'b', 'c', 'd', 'e', 'f'],
    layers: ['l1', 'l2', 'l3', 'l4', 'l5', 'l6', 'l7'],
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

const router = createRouter({
  history: createMemoryHistory(),
  routes: [
    { path: '/', component: { template: '<div />' } },
    { path: '/sets/:slug', component: { template: '<div />' } },
  ],
})

beforeEach(async () => {
  vi.clearAllMocks()
  resetCurrentSetForTests()
  userRef.value = { username: 'maria', role: 'internal' }
  mockedPrefs.mockResolvedValue({ currentSet: null })
  mockedRows.mockResolvedValue([])
  mockedChoose.mockResolvedValue('saved')
  mockedClear.mockResolvedValue('saved')
  await router.push('/')
  await router.isReady()
})

async function bar(props: Record<string, unknown> = {}) {
  const w = mount(CurrentSetBar, { props, global: { plugins: [router] } })
  await flushPromises()
  return w
}

describe('working in a set', () => {
  beforeEach(() => {
    mockedPrefs.mockResolvedValue({ currentSet: 'infrastructure-access' })
    mockedRows.mockResolvedValue([row()])
  })

  it('says exactly what the design says', async () => {
    mockedRows.mockResolvedValue([row({ status: 'published' })])
    const w = await bar()
    const line = w.get('[data-testid="current-set-bar-working"]').text().replace(/\s+/g, ' ')
    expect(line).toBe(
      'Working in Infrastructure access · 6 datasets · 7 layers · Open set · Change · Leave set',
    )
  })

  it('a draft reads as that line plus the one word that says so', async () => {
    const w = await bar()
    const line = w.get('[data-testid="current-set-bar-working"]').text().replace(/\s+/g, ' ')
    expect(line).toBe(
      'Working in Infrastructure access · Draft · 6 datasets · 7 layers · Open set · Change · Leave set',
    )
  })

  it('says what being in one changes, and fills nothing', async () => {
    const w = await bar({ startFrom: { name: 'Drinking water', datasets: ['x'] } })
    expect(w.get('[data-testid="current-set-bar-why"]').text()).toBe('Anything you add goes into this set.')
    expect(w.find('.blo-act--write').exists()).toBe(false)
  })

  it('Open set goes to the set WORKSPACE, not its catalog entry', async () => {
    const w = await bar()
    expect(w.get('[data-testid="current-set-bar-open"]').attributes('href')).toBe(
      '/sets/infrastructure-access',
    )
  })

  it('a published set carries no pill — published is the resting state', async () => {
    mockedRows.mockResolvedValue([row({ status: 'published' })])
    const w = await bar()
    expect(w.find('[data-testid="current-set-bar-pill"]').exists()).toBe(false)
  })

  it('Leave set stops working in it, and the bar falls back to the no-set line', async () => {
    const w = await bar()
    await w.get('[data-testid="current-set-bar-done"]').trigger('click')
    await flushPromises()
    expect(mockedClear).toHaveBeenCalled()
    expect(w.find('[data-testid="current-set-bar-none"]').exists()).toBe(true)
    expect(w.get('[data-testid="current-set-bar-why"]').text()).toBe(
      'Choose a set to collect datasets and layers as you go.',
    )
  })

  it('offers no "Start a set" while one is already current', async () => {
    const w = await bar({ startFrom: { name: 'Drinking water', datasets: ['drinking-water'] } })
    expect(w.find('[data-testid="current-set-bar-start"]').exists()).toBe(false)
  })
})

describe('not working in a set', () => {
  it('says so, and offers the picker', async () => {
    const w = await bar()
    const line = w.get('[data-testid="current-set-bar-none"]').text().replace(/\s+/g, ' ')
    expect(line).toBe('Not working in a set · Choose a set ▾')
  })

  it('offers "Start a set from this page" only where there is something to start from', async () => {
    const without = await bar()
    expect(without.find('[data-testid="current-set-bar-start"]').exists()).toBe(false)

    const with_ = await bar({ startFrom: { name: 'Drinking water', datasets: ['drinking-water'] } })
    const line = with_.get('[data-testid="current-set-bar-none"]').text().replace(/\s+/g, ' ')
    expect(line).toBe('Not working in a set · Choose a set ▾ · Start a set from this page (private draft)')
  })

  it('starting one makes a DRAFT from what the page handed over, and works in it', async () => {
    mockedCreate.mockResolvedValue({ slug: 'drinking-water-set', name: 'Drinking water', status: 'draft' })
    mockedRows.mockResolvedValue([row({ slug: 'drinking-water-set', name: 'Drinking water' })])
    const startFrom: StartFromThisPage = { name: 'Drinking water', datasets: ['drinking-water'] }
    const w = await bar({ startFrom })
    await w.get('[data-testid="current-set-bar-start"]').trigger('click')
    await flushPromises()
    expect(mockedCreate).toHaveBeenCalledWith({ name: 'Drinking water', datasets: ['drinking-water'] })
    expect(w.get('[data-testid="current-set-bar-note"]').text()).toBe('Started Drinking water as a private draft')
    expect(w.emitted('draft-made')?.[0]).toEqual(['drinking-water-set'])
  })
})

describe('the scratch state (DP-B4)', () => {
  it('names the scratch and what is on it, with the two things to do next', async () => {
    const w = await bar({ scratchLayers: 3, startFrom: { name: 'Three layers', layers: ['a', 'b', 'c'] } })
    const line = w.get('[data-testid="current-set-bar-scratch"]').text().replace(/\s+/g, ' ')
    expect(line).toBe('This map, not saved to a set · 3 layers · Save as a private set · Work in a set ▾')
  })

  it('one layer is one layer', async () => {
    const w = await bar({ scratchLayers: 1, startFrom: { name: 'One', layers: ['a'] } })
    expect(w.get('[data-testid="current-set-bar-count"]').text()).toBe('1 layer')
  })

  it('a map with nothing on it is not a scratch', async () => {
    const w = await bar({ scratchLayers: 0 })
    expect(w.find('[data-testid="current-set-bar-scratch"]').exists()).toBe(false)
    expect(w.find('[data-testid="current-set-bar-none"]').exists()).toBe(true)
  })

  it('the set wins over the scratch: a reader IN a set is told about the set', async () => {
    mockedPrefs.mockResolvedValue({ currentSet: 'infrastructure-access' })
    mockedRows.mockResolvedValue([row()])
    const w = await bar({ scratchLayers: 3 })
    expect(w.find('[data-testid="current-set-bar-scratch"]').exists()).toBe(false)
    expect(w.find('[data-testid="current-set-bar-working"]').exists()).toBe(true)
  })

  it('"Save as draft" makes the draft and tells the host to forget the scratch', async () => {
    mockedCreate.mockResolvedValue({ slug: 'three-layers', name: 'Three layers', status: 'draft' })
    const w = await bar({ scratchLayers: 3, startFrom: { name: 'Three layers', layers: ['a', 'b', 'c'] } })
    await w.get('[data-testid="current-set-bar-save-draft"]').trigger('click')
    await flushPromises()
    expect(mockedCreate).toHaveBeenCalledWith({ name: 'Three layers', layers: ['a', 'b', 'c'] })
    expect(w.emitted('draft-made')?.[0]).toEqual(['three-layers'])
  })
})

describe('the picker', () => {
  it('lists published sets and own drafts, drafts first', async () => {
    mockedRows.mockResolvedValue([
      row({ slug: 'team', name: 'The team one', status: 'published', updatedAt: '2026-12-11T00:00:00.000Z' }),
      row({ slug: 'mine', name: 'Mine', status: 'draft', updatedAt: '2026-12-09T00:00:00.000Z' }),
    ])
    const w = await bar()
    await w.get('[data-testid="current-set-bar-pick"]').trigger('click')
    const names = w.findAll('[data-testid="current-set-option"]').map(o => o.text())
    expect(names[0]).toContain('Mine')
    expect(names[0]).toContain('Draft')
    expect(names[1]).toContain('The team one')
    // What each one holds, so a reader can tell two sets apart by their
    // contents and not only by their names.
    expect(names[0]).toContain('6 datasets · 7 layers')
  })

  it('choosing one works in it', async () => {
    mockedRows.mockResolvedValue([row()])
    const w = await bar()
    await w.get('[data-testid="current-set-bar-pick"]').trigger('click')
    await w.get('[data-testid="current-set-option"]').trigger('click')
    await flushPromises()
    expect(mockedChoose).toHaveBeenCalledWith('infrastructure-access')
    expect(w.get('[data-testid="current-set-bar-name"]').text()).toBe('Infrastructure access')
    expect(w.find('[data-testid="current-set-bar-picker"]').exists()).toBe(false)
  })

  it('says so quietly when the deployment cannot remember the choice', async () => {
    mockedChoose.mockResolvedValue('unavailable')
    mockedRows.mockResolvedValue([row()])
    const w = await bar()
    await w.get('[data-testid="current-set-bar-pick"]').trigger('click')
    await w.get('[data-testid="current-set-option"]').trigger('click')
    await flushPromises()
    expect(w.get('[data-testid="current-set-bar-note"]').text()).toContain('could not be remembered')
    expect(w.find('[data-testid="current-set-bar-error"]').exists()).toBe(false)
  })

  it('an empty picker still leads somewhere', async () => {
    const w = await bar({ startFrom: { name: 'This page', datasets: ['x'] } })
    await w.get('[data-testid="current-set-bar-pick"]').trigger('click')
    expect(w.get('[data-testid="current-set-bar-picker-empty"]').text()).toBe('You have no sets yet.')
    expect(w.find('[data-testid="current-set-bar-picker-start"]').exists()).toBe(true)
  })
})

describe('who sees it', () => {
  it('renders nothing at all for a reader with no session', async () => {
    userRef.value = null
    const w = await bar({ scratchLayers: 3 })
    expect(w.find('[data-testid="current-set-bar"]').exists()).toBe(false)
    // A comment, and not one element: the public map's panel gains nothing.
    expect(w.html()).toContain('<!--v-if-->')
    expect(w.element.querySelector('*')).toBeNull()
  })

  it('renders nothing before the reads have settled — no flash of "Not working in a set"', () => {
    mockedPrefs.mockReturnValue(new Promise(() => {}))
    mockedRows.mockReturnValue(new Promise(() => {}))
    const w = mount(CurrentSetBar, { global: { plugins: [router] } })
    expect(w.find('[data-testid="current-set-bar-none"]').exists()).toBe(false)
  })
})

describe('compact, over a map', () => {
  beforeEach(() => {
    mockedPrefs.mockResolvedValue({ currentSet: 'infrastructure-access' })
    mockedRows.mockResolvedValue([row()])
  })
  const has = (w: Awaited<ReturnType<typeof bar>>, id: string) => w.find(`[data-testid="current-set-bar-${id}"]`).exists()

  it('says the set and the way to it, and keeps the rest behind one press', async () => {
    const w = await bar({ compact: true })
    expect(w.get('[data-testid="current-set-bar-working"]').text()).toContain('Working in Infrastructure access')
    expect(w.get('[data-testid="current-set-bar-open"]').attributes('href')).toBe('/sets/infrastructure-access')
    for (const id of ['why', 'change', 'done', 'holds', 'pill']) expect(has(w, id)).toBe(false)
    // What was left out is on the name.
    expect(w.get('.csb-compact-name').attributes('title')).toBe(
      'Infrastructure access · Draft · 6 datasets · 7 layers. Anything you add goes into this set.',
    )

    const more = w.get('[data-testid="current-set-bar-more"]')
    expect(more.attributes('aria-label')).toBe('Change or leave this set')
    await more.trigger('click')
    expect(more.attributes('aria-expanded')).toBe('true')
    expect(w.get('[data-testid="current-set-bar-why"]').text()).toBe('Anything you add goes into this set.')
    await w.get('[data-testid="current-set-bar-change"]').trigger('click')
    expect(has(w, 'picker')).toBe(true)
    // The picker goes with the menu it was opened from.
    await more.trigger('click')
    expect(has(w, 'picker')).toBe(false)
  })

  it('leaves the set from the menu', async () => {
    const w = await bar({ compact: true })
    await w.get('[data-testid="current-set-bar-more"]').trigger('click')
    await w.get('[data-testid="current-set-bar-done"]').trigger('click')
    await flushPromises()
    expect(mockedClear).toHaveBeenCalled()
    expect(has(w, 'none')).toBe(true)
  })

  it('with no set, is one line, the rest on hover and in the picker', async () => {
    mockedPrefs.mockResolvedValue({ currentSet: null })
    for (const scratchLayers of [0, 3]) {
      const w = await bar({ compact: true, scratchLayers, startFrom: { name: 'x', layers: ['pct_Black'] } })
      const line = w.get('[data-testid="current-set-bar-none"]')
      expect(line.text()).toBe('Not working in a set · Choose a set ▾')
      expect(line.attributes('title')).toContain('Choose a set to collect datasets and layers as you go')
      expect(w.get('.current-set-bar').element.children).toHaveLength(1)
      await w.get('[data-testid="current-set-bar-pick"]').trigger('click')
      expect(has(w, 'picker-start')).toBe(true)
      w.unmount()
      resetCurrentSetForTests()
    }
  })

  it('draws nothing for a visitor', async () => {
    userRef.value = null
    expect((await bar({ compact: true })).find('.current-set-bar').exists()).toBe(false)
  })
})

describe('slim, at the end of a title row', () => {
  it('is one line with the explanation on hover, and hangs what it opens under it', async () => {
    mockedPrefs.mockResolvedValue({ currentSet: null })
    mockedRows.mockResolvedValue([row()])
    const w = await bar({ slim: true, startFrom: { name: 'Lead pipes', datasets: ['lead-pipes'] } })
    const line = w.get('[data-testid="current-set-bar-none"]')
    expect(line.text()).toBe('Not working in a set · Choose a set ▾')
    expect(line.attributes('title')).toContain('Choose a set to collect datasets')
    expect(w.find('[data-testid="current-set-bar-why"]').exists()).toBe(false)
    await w.get('[data-testid="current-set-bar-pick"]').trigger('click')
    // Starting one from the page is still here, one press in.
    expect(w.find('.csb-drop [data-testid="current-set-bar-picker-start"]').exists()).toBe(true)
    // Over the page, so a press on the page puts it away.
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    await flushPromises()
    expect(w.find('[data-testid="current-set-bar-picker"]').exists()).toBe(false)
  })
})
