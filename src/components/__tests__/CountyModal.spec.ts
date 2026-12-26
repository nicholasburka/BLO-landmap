import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { ref } from 'vue'
import { createRouter, createMemoryHistory } from 'vue-router'

/**
 * The county modal's one internal action (P5-55): "Add to shortlist".
 *
 * The modal itself is the PUBLIC map's county detail panel, so the rule
 * under test is mostly a negative one — a logged-out visitor must not see
 * one extra pixel of it.
 */
const internalUser = ref<{ username: string; role: 'internal' } | null>(null)
vi.mock('@/composables/useAuth', () => ({
  useAuth: () => ({ internalUser, internalAuthSettled: ref(true), internalAuthReady: Promise.resolve() }),
  registerLogoutHook: vi.fn(),
}))

import { MAX_COMPARE_COUNTIES, clearShortlist, shortlist } from '@/lib/compare'
import { loadPlaces, resetPlacesForTests } from '@/lib/selections'
import CountyModal from '../CountyModal.vue'

const router = createRouter({
  history: createMemoryHistory(),
  routes: [{ path: '/:pathMatch(.*)*', component: { template: '<div />' } }],
})

async function mountModal(countyId = '47157', props: Record<string, unknown> = {}) {
  await loadPlaces() // App.vue's job
  const wrapper = mount(CountyModal, {
    props: { show: true, countyId, countyName: 'Shelby County', ...props },
    global: { plugins: [router] },
  })
  await flushPromises()
  return wrapper
}

beforeEach(() => {
  localStorage.clear()
  clearShortlist()
  internalUser.value = null
  resetPlacesForTests()
  // The modal fetches national averages on mount; it already tolerates a
  // failure, so a rejection keeps the test from touching the network.
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')))
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('CountyModal — add to shortlist (P5-55)', () => {
  it('renders nothing about shortlists on the public map', async () => {
    const w = await mountModal()
    expect(w.find('[data-testid="modal-shortlist"]').exists()).toBe(false)
    expect(w.find('.shortlist-row').exists()).toBe(false)
    expect(w.text()).not.toContain('shortlist')
  })

  it('offers the button once someone is signed in, and adds this county', async () => {
    internalUser.value = { username: 'maria', role: 'internal' }
    const w = await mountModal('47157')
    const button = w.get('[data-testid="modal-shortlist"]')
    expect(button.text()).toBe('Add to shortlist')
    // Nothing to compare yet, so no link out.
    expect(w.find('[data-testid="modal-compare-link"]').exists()).toBe(false)

    await button.trigger('click')
    expect(shortlist.value).toEqual(['47157'])
    expect(w.get('[data-testid="modal-shortlist"]').text()).toContain('On shortlist')
    expect(w.get('[data-testid="modal-compare-link"]').text()).toBe('Compare 1 shortlisted county →')
    expect(w.get('[data-testid="modal-compare-link"]').attributes('href')).toBe('/compare')
  })

  it('counts the counties waiting in the link, and stops at twelve', async () => {
    internalUser.value = { username: 'maria', role: 'internal' }
    shortlist.value = Array.from({ length: MAX_COMPARE_COUNTIES }, (_, i) => String(20000 + i))
    const w = await mountModal('47157')
    expect(w.get('[data-testid="modal-compare-link"]').text()).toBe('Compare 12 shortlisted counties, not including this one →')
    const button = w.get('[data-testid="modal-shortlist"]')
    expect(button.text()).toBe('Shortlist full')
    expect(button.attributes('disabled')).toBeDefined()
    await button.trigger('click')
    expect(shortlist.value).toHaveLength(MAX_COMPARE_COUNTIES)
  })
})

describe('CountyModal — what the index score is called', () => {
  const SCORED = { combinedScoreV2: { blo_score_v2: 3.29 } }

  it('names it the BLO Livability Index with nothing turned on', async () => {
    const w = await mountModal('47157', SCORED)
    expect(w.get('.blo-v2-section .score-header').text()).toContain('BLO Livability Index:')
    expect(w.find('[data-testid="modal-every-measure"]').exists()).toBe(false)
  })

  it('still does when the reader has layers of their own on, and heads the list under it separately', async () => {
    const w = await mountModal('47157', { ...SCORED, score: 71, activeStats: [{ layerId: 'pct_Black', name: 'Percent Black', value: '54%' }] })
    expect(w.get('[data-testid="modal-active"]').text()).toContain('Your score:')
    const header = w.get('.blo-v2-section .score-header').text()
    expect(header).toContain('BLO Livability Index:')
    expect(header).not.toContain('Every public measure')
    expect(w.get('[data-testid="modal-every-measure"]').text()).toBe('Every public measure for this county')
  })
})

describe('CountyModal — place report (P5-58)', () => {
  it('is not on the public map at all', async () => {
    const w = await mountModal()
    expect(w.find('[data-testid="modal-place-report"]').exists()).toBe(false)
    expect(w.text()).not.toContain('Place report')
  })

  it('links a signed-in user to this county’s report', async () => {
    internalUser.value = { username: 'maria', role: 'internal' }
    const w = await mountModal('13121')
    const link = w.get('[data-testid="modal-place-report"]')
    expect(link.text()).toContain('Place report')
    expect(link.attributes('href')).toBe('/place?geoid=13121')
  })

  it('asks first, and Escape answers the question rather than closing the modal (RF-3)', async () => {
    internalUser.value = { username: 'maria', role: 'internal' }
    await router.push('/')
    const w = await mountModal('47157')
    await w.get('[data-testid="modal-place-report"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/')
    expect(document.querySelector('[data-testid="leave-place"]')?.textContent).toContain('Shelby County, TN')

    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flushPromises()
    expect(document.querySelector('[data-testid="leave-place"]')).toBeNull()
    expect(w.emitted('close')).toBeUndefined()
  })
})

describe('CountyModal — a visitor and the team’s pages', () => {
  const STAT = [{ layerId: 'pct_Black', name: 'Percent Black', value: '54%', sourceHref: '/layers/pct_Black', sourceLabel: 'US Census Bureau' }]

  it('names the publisher to a visitor without linking to a page behind the login', async () => {
    internalUser.value = null
    const w = await mountModal('47157', { activeStats: STAT })
    expect(w.get('[data-testid="modal-source-plain"]').text()).toBe('US Census Bureau')
    expect(w.html()).not.toContain('/layers/pct_Black')
    w.unmount()
  })

  it('links it for someone on the team', async () => {
    internalUser.value = { username: 'maria', role: 'internal' }
    const w = await mountModal('47157', { activeStats: STAT })
    expect(w.find('[data-testid="modal-source-plain"]').exists()).toBe(false)
    expect(w.html()).toContain('/layers/pct_Black')
    w.unmount()
  })
})
