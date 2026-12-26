import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { mount, flushPromises } from '@vue/test-utils'
import { createRouter, createMemoryHistory, type Router } from 'vue-router'

/**
 * Your work (DP-B3) — the first list in the product that can show somebody
 * their own drafts, because a draft has no catalog row to be found by.
 *
 * Only the list request is faked. The ownership rule, the ordering, the
 * "Contents" line, the archived toggle's second request and the verbs (which are
 * `SetLifecycleControls`, mounted for real) are the component.
 */
vi.mock('@/lib/workingSets', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/workingSets')>()),
  fetchWorkingSetRows: vi.fn(),
  archiveWorkingSet: vi.fn(),
  deleteWorkingSetDraft: vi.fn(),
  forkWorkingSet: vi.fn(),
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
  deleteWorkingSetDraft,
  fetchWorkingSetRows,
  forkWorkingSet,
  type WorkingSetRow,
} from '@/lib/workingSets'
import YourWork from '../YourWork.vue'

const mockedRows = vi.mocked(fetchWorkingSetRows)
const mockedDelete = vi.mocked(deleteWorkingSetDraft)
const mockedFork = vi.mocked(forkWorkingSet)

function row(over: Partial<WorkingSetRow> = {}): WorkingSetRow {
  return {
    slug: 'infrastructure-access',
    name: 'Infrastructure access',
    purpose: '',
    description: '',
    datasets: ['a', 'b', 'c', 'd', 'e', 'f'],
    layers: ['l1', 'l2', 'l3', 'l4', 'l5', 'l6', 'l7'],
    sites: 'a',
    derivedCount: 1,
    savedBy: 'maria',
    savedAt: '2026-12-01T10:00:00Z',
    updatedAt: '2026-12-10T10:00:00Z',
    views: [],
    status: 'draft',
    owner: 'maria',
    ...over,
  } as WorkingSetRow
}

const MINE: WorkingSetRow[] = [
  row(),
  row({
    slug: 'redevelopment-dashboard',
    name: 'Redevelopment dashboard',
    status: 'published',
    updatedAt: '2026-12-11T09:00:00Z',
  }),
  // Somebody else's published set: in the list the route sends, and NOT in
  // this section — "your work" is one person's.
  row({ slug: 'water-access', name: 'Water access', status: 'published', owner: 'nick', savedBy: 'nick' }),
]

let router: Router

async function mountIt(rows: WorkingSetRow[] = MINE) {
  mockedRows.mockImplementation(async status =>
    status === 'archived' ? rows.filter(r => r.status === 'archived') : rows.filter(r => r.status !== 'archived'),
  )
  router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/:pathMatch(.*)*', component: { template: '<div />' } }],
  })
  await router.push('/analysis')
  await router.isReady()
  const w = mount(YourWork, { global: { plugins: [router] } })
  await flushPromises()
  return w
}

const names = (w: Awaited<ReturnType<typeof mountIt>>) =>
  w.findAll('[data-testid="your-work-name"]').map(a => a.text())

beforeEach(() => {
  vi.clearAllMocks()
  userRef.value = { username: 'maria', role: 'internal' }
})

describe('whose work it is', () => {
  it('lists the caller’s drafts and the published sets they own, and nobody else’s', async () => {
    const w = await mountIt()
    expect(names(w)).toEqual(['Redevelopment dashboard', 'Infrastructure access'])
    expect(names(w)).not.toContain('Water access')
  })

  it('is newest edit first', async () => {
    const w = await mountIt([
      row({ slug: 'old', name: 'Old', updatedAt: '2026-11-01T10:00:00Z' }),
      row({ slug: 'newest', name: 'Newest', updatedAt: '2026-12-11T10:00:00Z' }),
      row({ slug: 'middle', name: 'Middle', updatedAt: '2026-12-05T10:00:00Z' }),
    ])
    expect(names(w)).toEqual(['Newest', 'Middle', 'Old'])
  })

  it('falls back to when a set was saved, rather than dropping it to the bottom', async () => {
    const w = await mountIt([
      row({ slug: 'never-edited', name: 'Never edited', updatedAt: '', savedAt: '2026-12-11T10:00:00Z' }),
      row({ slug: 'edited', name: 'Edited', updatedAt: '2026-12-05T10:00:00Z' }),
    ])
    expect(names(w)).toEqual(['Never edited', 'Edited'])
  })

  it('says what to do when there is nothing of your own — and never nudges about old drafts', async () => {
    const w = await mountIt([])
    expect(w.get('[data-testid="your-work-empty"]').text()).toBe(
      'Nothing of your own yet. Press New set to start one.',
    )
    expect(w.text()).not.toMatch(/stale|tidy|delete these|unused/i)
  })

  it('says the list did not load rather than showing an empty one', async () => {
    mockedRows.mockRejectedValue(new Error('bucket unhappy'))
    router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/:pathMatch(.*)*', component: { template: '<div />' } }],
    })
    await router.push('/analysis')
    const w = mount(YourWork, { global: { plugins: [router] } })
    await flushPromises()
    expect(w.find('[data-testid="your-work-error"]').exists()).toBe(true)
    expect(w.find('[data-testid="your-work-table"]').exists()).toBe(false)
  })
})

describe('the row', () => {
  it('carries the name as a link, the status, what it holds and when it moved', async () => {
    const w = await mountIt([row()])
    expect(w.get('[data-testid="your-work-name"]').attributes('href')).toBe('/sets/infrastructure-access')
    expect(w.get('[data-testid="your-work-status"]').text()).toBe('Draft')
    // Indexes are part of what a set holds — the difference between a set
    // somebody has worked in and one they started.
    expect(w.get('[data-testid="your-work-holds"]').text()).toBe('6 datasets · 7 layers · 1 index')
    expect(w.get('[data-testid="your-work-edited"]').text()).not.toBe('')
  })

  it('counts an empty set honestly', async () => {
    const w = await mountIt([row({ datasets: [], layers: [], derivedCount: 0 })])
    expect(w.get('[data-testid="your-work-holds"]').text()).toBe('Empty')
  })

  it('offers a draft Open · Publish · Delete, and a published set Open · Make my own copy · Archive', async () => {
    const w = await mountIt()
    const [published, draft] = w.findAll('[data-testid="your-work-row"]')
    expect(w.findAll('th').map(th => th.text())).toEqual(['Name', 'Status', 'Contents', 'Edited', 'Actions'])
    // Repeated in every row, so none of them is filled.
    expect(w.find('.blo-act--write').exists()).toBe(false)
    expect(draft.find('[data-testid="set-open"]').exists()).toBe(true)
    expect(draft.find('[data-testid="set-publish"]').exists()).toBe(true)
    expect(draft.find('[data-testid="set-delete"]').exists()).toBe(true)
    expect(draft.find('[data-testid="set-fork"]').exists()).toBe(false)

    expect(published.find('[data-testid="set-open"]').exists()).toBe(true)
    expect(published.find('[data-testid="set-fork"]').exists()).toBe(true)
    expect(published.find('[data-testid="set-archive"]').exists()).toBe(true)
    expect(published.find('[data-testid="set-delete"]').exists()).toBe(false)
  })

  it('reloads after a verb, and tells its host to as well', async () => {
    mockedDelete.mockResolvedValue({
      slug: 'infrastructure-access',
      name: 'Infrastructure access',
      undo: '/api/working-sets/infrastructure-access/undelete',
      undoDays: 1,
    })
    const w = await mountIt()
    const draft = w.findAll('[data-testid="your-work-row"]')[1]
    await draft.get('[data-testid="set-delete"]').trigger('click')
    await draft.get('[data-testid="set-delete-confirm"]').trigger('click')
    await flushPromises()
    expect(mockedRows).toHaveBeenCalledTimes(2)
    expect(w.emitted('changed')).toHaveLength(1)
  })

  it('reloads after a fork, because the fork is a new draft of your own', async () => {
    mockedFork.mockResolvedValue({ slug: 'x-fork', name: 'X (fork)' })
    const w = await mountIt()
    await w.findAll('[data-testid="your-work-row"]')[0].get('[data-testid="set-fork"]').trigger('click')
    await flushPromises()
    expect(mockedRows).toHaveBeenCalledTimes(2)
    expect(w.emitted('changed')).toHaveLength(1)
  })
})

describe('archived sets, behind the toggle', () => {
  const WITH_ARCHIVED = [...MINE, row({ slug: 'old-study', name: 'Old study', status: 'archived' })]

  it('asks for them only when somebody asks — they are a second request', async () => {
    const w = await mountIt(WITH_ARCHIVED)
    expect(mockedRows).toHaveBeenCalledTimes(1)
    expect(mockedRows).toHaveBeenCalledWith()
    expect(names(w)).not.toContain('Old study')

    await w.get('[data-testid="your-work-archived-toggle"]').trigger('click')
    await flushPromises()
    expect(mockedRows).toHaveBeenLastCalledWith('archived')
    expect(names(w)).toContain('Old study')
    expect(w.get('[data-testid="your-work-archived-toggle"]').text()).toBe('Hide archived')
  })

  it('offers Restore on an archived row, and nothing that deletes', async () => {
    const w = await mountIt(WITH_ARCHIVED)
    await w.get('[data-testid="your-work-archived-toggle"]').trigger('click')
    await flushPromises()
    const archived = w
      .findAll('[data-testid="your-work-row"]')
      .find(r => r.attributes('data-set') === 'old-study')!
    expect(archived.get('[data-testid="your-work-status"]').text()).toBe('Archived')
    expect(archived.find('[data-testid="set-restore"]').exists()).toBe(true)
    expect(archived.find('[data-testid="set-delete"]').exists()).toBe(false)
  })

  it('hides them again without a third request', async () => {
    const w = await mountIt(WITH_ARCHIVED)
    await w.get('[data-testid="your-work-archived-toggle"]').trigger('click')
    await flushPromises()
    await w.get('[data-testid="your-work-archived-toggle"]').trigger('click')
    await flushPromises()
    expect(names(w)).not.toContain('Old study')
    expect(mockedRows).toHaveBeenCalledTimes(2)
  })
})
