import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createRouter, createMemoryHistory, type Router } from 'vue-router'

/**
 * MW-3. The public map's way back, for a phone (or an old link) that opened
 * `/` from a library page. Two independent sources (the deep link's own
 * `origin`, or the browser's plain history), gated so a logged-out reader
 * never sees an internal page's title — see MapBackStrip.vue's own doc
 * comment for why `origin` never falls back to the history case.
 */

/** Mutable so one test can log in and the rest stay anonymous, same pattern
 *  MapCanvas.spec.ts uses. */
const auth = vi.hoisted(() => ({ internalUser: { value: null as unknown } }))
vi.mock('@/composables/useAuth', () => ({
  useAuth: () => ({ internalUser: auth.internalUser }),
  clearInternalSession: vi.fn(),
  registerLogoutHook: vi.fn(),
}))

import MapBackStrip from '../MapBackStrip.vue'

let router: Router

async function mountStrip(origin: { path: string; title: string } | null) {
  router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: { template: '<div />' } },
      { path: '/compare', component: { template: '<div />' } },
      { path: '/datasets', component: { template: '<div />' } },
      { path: '/library/:slug', component: { template: '<div />' } },
    ],
  })
  await router.push('/')
  await router.isReady()
  const wrapper = mount(MapBackStrip, {
    props: { origin },
    global: { plugins: [router] },
  })
  await flushPromises()
  return wrapper
}

function setReferrer(url: string): void {
  Object.defineProperty(document, 'referrer', { value: url, configurable: true })
}

function setHistoryLength(n: number): void {
  Object.defineProperty(window.history, 'length', { value: n, configurable: true })
}

const sameOrigin = () => `${window.location.origin}/library/data-centers-fractracker`

beforeEach(() => {
  auth.internalUser.value = null
  setReferrer('')
  setHistoryLength(1)
})

afterEach(() => {
  setReferrer('')
  setHistoryLength(1)
})

describe('MapBackStrip (MW-3)', () => {
  describe('origin present: "Back to <title>"', () => {
    it('renders a RouterLink to the origin path, logged out, for a non-internal path', async () => {
      const wrapper = await mountStrip({ path: '/compare', title: 'Compare' })
      const link = wrapper.get('[data-testid="map-back"]')
      expect(link.text()).toBe('Back to Compare')
      expect(link.classes()).toContain('blo-act')
      expect(link.element.tagName).toBe('A')
      expect(link.attributes('href')).toBe('/compare')
    })

    it('renders even when a same-origin referrer with history is also present — origin wins outright', async () => {
      setReferrer(sameOrigin())
      setHistoryLength(2)
      const wrapper = await mountStrip({ path: '/compare', title: 'Compare' })
      expect(wrapper.get('[data-testid="map-back"]').text()).toBe('Back to Compare')
    })

    it('renders an internal-library origin for a logged-in (internal) reader', async () => {
      auth.internalUser.value = { username: 'nick', role: 'admin' }
      const wrapper = await mountStrip({ path: '/library/data-centers-fractracker', title: 'Data Centers' })
      expect(wrapper.get('[data-testid="map-back"]').text()).toBe('Back to Data Centers')
    })
  })

  describe('origin present but internal, logged out: nothing', () => {
    it('renders nothing for an internal library path when logged out', async () => {
      const wrapper = await mountStrip({ path: '/library/data-centers-fractracker', title: 'Data Centers' })
      expect(wrapper.find('[data-testid="map-back"]').exists()).toBe(false)
      expect(wrapper.text()).toBe('')
    })

    it('does not fall back to a plain Back button even if history would otherwise allow one', async () => {
      setReferrer(sameOrigin())
      setHistoryLength(2)
      const wrapper = await mountStrip({ path: '/datasets', title: 'Datasets' })
      expect(wrapper.find('[data-testid="map-back"]').exists()).toBe(false)
    })

    it('checks every internal prefix the library writes `from=` for', async () => {
      const internalPaths = ['/library/x', '/datasets', '/docs', '/analysis', '/sets/x', '/place', '/chat', '/views/x', '/wiki', '/kb', '/search', '/new', '/account']
      for (const path of internalPaths) {
        const wrapper = await mountStrip({ path, title: 'Internal' })
        expect(wrapper.find('[data-testid="map-back"]').exists()).toBe(false)
      }
    })
  })

  describe('no origin: plain Back from history', () => {
    it('renders a plain Back button when the referrer is same-origin and there is history to go back to', async () => {
      setReferrer(sameOrigin())
      setHistoryLength(2)
      const wrapper = await mountStrip(null)
      const btn = wrapper.get('[data-testid="map-back"]')
      expect(btn.text()).toBe('Back')
      expect(btn.classes()).toContain('blo-act')
      expect(btn.element.tagName).toBe('BUTTON')
    })

    it('calls router.back() on click', async () => {
      setReferrer(sameOrigin())
      setHistoryLength(2)
      const wrapper = await mountStrip(null)
      const spy = vi.spyOn(router, 'back').mockImplementation(() => {})
      await wrapper.get('[data-testid="map-back"]').trigger('click')
      expect(spy).toHaveBeenCalledTimes(1)
    })

    it('renders nothing when the referrer is cross-origin', async () => {
      setReferrer('https://totally-different-host.example/')
      setHistoryLength(2)
      const wrapper = await mountStrip(null)
      expect(wrapper.find('[data-testid="map-back"]').exists()).toBe(false)
    })

    it('renders nothing when there is no referrer at all', async () => {
      setReferrer('')
      setHistoryLength(2)
      const wrapper = await mountStrip(null)
      expect(wrapper.find('[data-testid="map-back"]').exists()).toBe(false)
    })

    it('renders nothing when the referrer is same-origin but there is no history to go back to', async () => {
      setReferrer(sameOrigin())
      setHistoryLength(1)
      const wrapper = await mountStrip(null)
      expect(wrapper.find('[data-testid="map-back"]').exists()).toBe(false)
    })
  })
})
