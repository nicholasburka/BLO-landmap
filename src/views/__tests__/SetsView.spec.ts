import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { mount, flushPromises } from '@vue/test-utils'
import { createRouter, createMemoryHistory, type Router } from 'vue-router'

/**
 * `/sets` (DP-B6, nav half): Your work, then the library's own sets with a
 * status filter.
 *
 * Only the list request is faked. The two sections, the filter's four options
 * and the one thing the filter has to be honest about — `?status=draft`
 * returns the CALLER's drafts, because a draft is nobody else's business —
 * are the page.
 */
vi.mock('@/lib/workingSets', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/workingSets')>()),
  fetchWorkingSetRows: vi.fn(),
}))

const userRef = ref<{ username: string; role: 'admin' | 'internal' } | null>({
  username: 'maria',
  role: 'internal',
})
vi.mock('@/composables/useAuth', () => ({
  useAuth: () => ({ internalUser: userRef }),
  registerLogoutHook: vi.fn(),
}))

import { fetchWorkingSetRows, type WorkingSetRow } from '@/lib/workingSets'
import SetsView from '../SetsView.vue'
import { readStyles, mediaBlock, ruleFor } from '@/testing/sfcStyles'

const mockedRows = vi.mocked(fetchWorkingSetRows)

function row(over: Partial<WorkingSetRow> = {}): WorkingSetRow {
  return {
    slug: 'redevelopment-dashboard',
    name: 'Redevelopment dashboard',
    purpose: '',
    description: '',
    datasets: ['a', 'b'],
    layers: ['l1'],
    sites: 'a',
    derivedCount: 0,
    savedBy: 'nick',
    savedAt: '2026-12-01T10:00:00Z',
    updatedAt: '2026-12-10T10:00:00Z',
    views: [],
    status: 'published',
    owner: 'nick',
    ...over,
  } as WorkingSetRow
}

const PUBLISHED = [
  row(),
  row({
    slug: 'water-access',
    name: 'Water access',
    owner: 'maria',
    savedBy: 'maria',
    updatedAt: '2026-12-11T09:00:00Z',
  }),
]

let router: Router

async function mountIt(rows: WorkingSetRow[] = PUBLISHED) {
  mockedRows.mockResolvedValue(rows)
  router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/:pathMatch(.*)*', component: { template: '<div />' } }],
  })
  await router.push('/sets')
  await router.isReady()
  const w = mount(SetsView, { global: { plugins: [router] } })
  await flushPromises()
  return w
}

const listed = (w: Awaited<ReturnType<typeof mountIt>>) =>
  w.findAll('[data-testid="sets-row-name"]').map(a => a.text())

beforeEach(() => {
  vi.clearAllMocks()
  userRef.value = { username: 'maria', role: 'internal' }
})

describe('the page', () => {
  it('puts Your work first, then the library’s sets', async () => {
    const w = await mountIt()
    expect(w.get('h1').text()).toBe('Sets')
    const yours = w.get('[data-testid="your-work"]')
    const theirs = w.get('[data-testid="library-sets"]')
    // DOM order is reading order: a person's own work leads.
    expect(yours.element.compareDocumentPosition(theirs.element) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('says a draft is private, before anybody wonders where theirs went', async () => {
    const w = await mountIt()
    expect(w.get('.lede').text()).toContain('New sets are private until you publish them.')
  })

  it('fills New set and nothing else, and opens the map in place', async () => {
    const w = await mountIt()
    expect(w.findAll('.blo-act--write').map(b => b.text())).toEqual(['New set'])
    await w.get('[data-testid="sets-new"]').trigger('click')
    expect(w.find('[data-testid="explore-map"]').exists()).toBe(true)
    expect(w.get('[data-testid="sets-new"]').text()).toBe('Close the map')
  })

  it('opens on the published sets, newest edit first', async () => {
    const w = await mountIt()
    expect(mockedRows).toHaveBeenCalledWith('published')
    expect(listed(w)).toEqual(['Water access', 'Redevelopment dashboard'])
  })

  it('names each set’s standing, what it holds and whose it is', async () => {
    const w = await mountIt([row()])
    expect(w.get('[data-testid="sets-row-name"]').attributes('href')).toBe('/sets/redevelopment-dashboard')
    expect(w.get('[data-testid="sets-row-status"]').text()).toBe('Published')
    expect(w.get('[data-testid="sets-row-holds"]').text()).toBe('2 datasets · 1 layer')
    expect(w.get('[data-testid="sets-row-who"]').text()).toContain('nick')
    expect(w.get('[data-testid="sets-row-who"]').text()).toContain('edited')
  })

  it('says so when there is nothing, rather than showing a blank list', async () => {
    const w = await mountIt([])
    expect(w.get('[data-testid="sets-empty"]').text()).toContain('Press New set to start one')
  })

  it('says the list did not load rather than claiming the library is empty', async () => {
    mockedRows.mockRejectedValue(new Error('bucket unhappy'))
    router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/:pathMatch(.*)*', component: { template: '<div />' } }],
    })
    await router.push('/sets')
    const w = mount(SetsView, { global: { plugins: [router] } })
    await flushPromises()
    expect(w.find('[data-testid="sets-error"]').exists()).toBe(true)
    expect(w.find('[data-testid="sets-list"]').exists()).toBe(false)
  })
})

describe('the status filter', () => {
  it('offers the four things the server can honestly answer', async () => {
    const w = await mountIt()
    expect(
      w
        .get('[data-testid="sets-status-filter"]')
        .findAll('option')
        .map(o => o.text()),
    ).toEqual(['Everything you can see', 'Published', 'Your drafts', 'Archived'])
  })

  it('re-asks the route for the kind that was chosen', async () => {
    const w = await mountIt()
    await w.get('[data-testid="sets-status-filter"]').setValue('archived')
    await flushPromises()
    expect(mockedRows).toHaveBeenLastCalledWith('archived')

    await w.get('[data-testid="sets-status-filter"]').setValue('')
    await flushPromises()
    // Everything the caller may see is the route's own default.
    expect(mockedRows).toHaveBeenLastCalledWith(undefined)
  })

  it('says out loud that the only drafts it can show are yours', async () => {
    const w = await mountIt()
    expect(w.find('[data-testid="sets-drafts-note"]').exists()).toBe(false)
    await w.get('[data-testid="sets-status-filter"]').setValue('draft')
    await flushPromises()
    expect(w.get('[data-testid="sets-drafts-note"]').text()).toBe(
      'A draft is private, so the only drafts here are your own.',
    )
  })

  it('pills a draft as a draft wherever it appears in the list', async () => {
    const w = await mountIt([row({ slug: 'mine', name: 'Mine', status: 'draft', owner: 'maria', savedBy: 'maria' })])
    await w.get('[data-testid="sets-status-filter"]').setValue('draft')
    await flushPromises()
    expect(w.get('[data-testid="sets-row-status"]').text()).toBe('Draft')
  })
})

describe('phone layout (P5-60 guards)', () => {
  it('keeps the page from setting its own width', () => {
    const phone = mediaBlock(readStyles('src/views/SetsView.vue'), 640)
    for (const selector of ['.sets-view', '.sets-panel', '.sets-header']) {
      expect(ruleFor(phone, selector), selector).toContain('max-width: 100%')
    }
  })

  it('gives a row a thumb-sized target', () => {
    const phone = mediaBlock(readStyles('src/views/SetsView.vue'), 640)
    expect(ruleFor(phone, '.sets-row')).toContain('min-height: 44px')
  })
})
