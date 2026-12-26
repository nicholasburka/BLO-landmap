import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createMemoryHistory, createRouter, type Router } from 'vue-router'

/**
 * PP-A3 at boot: a cold load, where `/api/me` answers after everything has
 * mounted. The page is a real `CurrentSetBar`, because it is what used to ask
 * too early and settle on "Not working in a set" for a reader who had one.
 */
const { userRef, settled, session, internalFetch } = await vi.hoisted(async () => {
  const { ref } = await import('vue')
  return {
    userRef: ref<{ username: string; role: string } | null>(null),
    settled: ref(false),
    session: { ready: Promise.resolve(), answer: () => {} },
    internalFetch: vi.fn(),
  }
})
vi.mock('@/composables/useAuth', () => ({
  useAuth: () => ({
    internalUser: userRef,
    internalAuthSettled: settled,
    internalAuthReady: session.ready,
    logoutInternal: vi.fn(),
  }),
  registerLogoutHook: vi.fn(),
}))
vi.mock('@/lib/apiBase', () => ({ API_URL: 'http://api.test', internalFetch }))

import App from '../App.vue'
import CurrentSetBar from '@/components/CurrentSetBar.vue'
import { clearShortlist, shortlist } from '@/lib/compare'
import { resetCurrentSetForTests, useCurrentSet } from '@/composables/useCurrentSet'
import { resetPlacesForTests } from '@/lib/selections'
import { placesServer } from '@/testing/placesServer'

let server: ReturnType<typeof placesServer>
let router: Router
let w: VueWrapper

/** `/api/me` answers. */
async function answerMe(username: string | null) {
  userRef.value = username ? { username, role: 'internal' } : null
  settled.value = true
  session.answer()
  await vi.dynamicImportSettled()
  await flushPromises()
}

async function open(path: string) {
  router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: CurrentSetBar },
      { path: '/:pathMatch(.*)*', component: { template: '<div />' } },
    ],
  })
  await router.push(path)
  w = mount(App, { global: { plugins: [router], stubs: { GlobalSearch: true, InternalHeaderTools: true } } })
  await flushPromises()
}

const notice = () => w.find('[data-testid="places-moved"] [role="status"]')

beforeEach(() => {
  userRef.value = null
  settled.value = false
  session.ready = new Promise(resolve => (session.answer = resolve))
  resetPlacesForTests()
  resetCurrentSetForTests()
  clearShortlist()
  server = placesServer()
  server.current = 'memphis'
  internalFetch.mockReset().mockImplementation(server.serve)
})

afterEach(() => w.unmount())

describe('a cold load, signed in', () => {
  it('asks nothing until the session answers, then moves the shortlist in and says so once', async () => {
    shortlist.value = ['47157', '28033', '28143']
    await open('/')
    expect(server.calls).toEqual([])
    expect(shortlist.value).toHaveLength(3)

    await answerMe('maria')
    await vi.waitFor(() => expect(notice().exists()).toBe(true))
    expect(notice().text()).toBe('3 shortlisted counties are now marked in Memphis')
    expect(server.held.memphis).toEqual(['47157', '28033', '28143'])
    expect(shortlist.value).toEqual([])

    // A query rewritten on the same page is not leaving it.
    await router.push('/?layers=x')
    expect(notice().exists()).toBe(true)
    await router.push('/kb')
    expect(notice().exists()).toBe(false)
    const badge = w.get('[data-testid="shortlist-badge"]')
    expect(badge.text()).toBe('3')
    expect(badge.attributes('aria-label')).toBe('3 marked places in Memphis')
  })

  it('is still up when the page it arrived ahead of finally opens', async () => {
    shortlist.value = ['47157']
    await open('/')
    let arrive = () => {}
    router.addRoute({
      path: '/compare',
      component: () => new Promise(resolve => (arrive = () => resolve({ template: '<div />' }))),
    })
    const going = router.push('/compare')
    await flushPromises()
    await answerMe('maria')
    await vi.waitFor(() => expect(notice().exists()).toBe(true))
    arrive()
    await going
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/compare')
    expect(notice().exists()).toBe(true)
  })

  it('the map’s bar finds the saved set rather than settling on none', async () => {
    await open('/')
    await answerMe('maria')
    await vi.waitFor(() => expect(w.get('[data-testid="current-set-bar-name"]').text()).toBe('Memphis'))
    expect(notice().exists()).toBe(false)
  })

  it('keeps the shortlist and says nothing when the move fails', async () => {
    shortlist.value = ['47157']
    server.failNext = true
    await open('/')
    await answerMe('maria')
    await vi.waitFor(() => expect(server.failNext).toBe(false))
    await flushPromises()
    expect(notice().exists()).toBe(false)
    expect(shortlist.value).toEqual(['47157'])
  })

  it('leaves the shortlist where it is until a set is chosen, and can be dismissed', async () => {
    shortlist.value = ['47157']
    server.current = null
    await open('/kb')
    await answerMe('maria')
    await vi.waitFor(() => expect(server.calls).toContain('GET /api/working-sets'))
    await flushPromises()
    expect(w.get('[data-testid="shortlist-badge"]').attributes('aria-label')).toBe('1 county on the shortlist')

    await useCurrentSet().choose('memphis')
    await vi.waitFor(() => expect(notice().exists()).toBe(true))
    expect(notice().text()).toBe('1 shortlisted county is now marked in Memphis')
    await w.get('[data-testid="places-moved-dismiss"]').trigger('click')
    expect(notice().exists()).toBe(false)
  })
})

describe('a published set, which the whole team can see', () => {
  const ask = async () => {
    shortlist.value = ['47157', '28033', '28143']
    server.status = 'published'
    await open('/')
    await answerMe('maria')
    await vi.waitFor(() => expect(notice().exists()).toBe(true))
  }
  const press = async (id: string) => {
    await w.get(`[data-testid="${id}"]`).trigger('click')
    await flushPromises()
  }

  it('is asked about first, and the question outlives a page', async () => {
    await ask()
    expect(notice().text()).toBe(
      'You have 3 shortlisted counties. Mark them in Memphis? Everyone on the team can see this set.',
    )
    await router.push('/kb')
    expect(notice().text()).toContain('Mark them in Memphis?')
    expect(server.held.memphis).toBeUndefined()
    expect(shortlist.value).toHaveLength(3)

    await press('places-move')
    expect(server.held.memphis).toEqual(['47157', '28033', '28143'])
    expect(shortlist.value).toEqual([])
    expect(notice().text()).toBe('3 shortlisted counties are now marked in Memphis')
  })

  it('says why the move failed, and asks again', async () => {
    await ask()
    server.failNext = true
    await press('places-move')
    expect(w.get('[data-testid="places-moved"] [role="alert"]').text()).toContain('could not be moved to Memphis')
    expect(shortlist.value).toHaveLength(3)
    expect(w.find('[data-testid="places-move"]').exists()).toBe(true)
  })

  it('"Keep" loses nothing and is remembered until the shortlist changes', async () => {
    await ask()
    await press('places-keep')
    expect(notice().text()).toContain('Kept on this device')
    expect(shortlist.value).toHaveLength(3)
    await press('places-moved-dismiss')
    expect(notice().exists()).toBe(false)
    expect(localStorage.getItem('blo:shortlist-kept')).toBe('47157,28033,28143')

    shortlist.value = ['47157']
    await flushPromises()
    expect(notice().text()).toContain('You have 1 shortlisted county. Mark it in Memphis?')
  })
})

it('a logged-out visitor asks for nothing', async () => {
  await open('/')
  await answerMe(null)
  expect(server.calls).toEqual([])
  expect(notice().exists()).toBe(false)
})
