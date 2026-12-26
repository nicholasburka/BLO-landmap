import { describe, it, expect, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createRouter, createMemoryHistory, RouterLink, type Router } from 'vue-router'
import LeaveForPlaceReport from '../LeaveForPlaceReport.vue'

/**
 * Place report asks before it takes you away (RF-3).
 *
 * Mounted around a real `RouterLink` with a real router, because the thing
 * most likely to break is the order the two click handlers run in: a plain
 * `@click` would ask the question on a page that had already changed.
 */
let router: Router

const PAGE = '/library/flood?tab=data&q=ga'

async function mountAt(path = PAGE, to = '/place?geoid=47157', heading = 'Flood risk', nothingToLose = false) {
  router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/:pathMatch(.*)*', component: { template: '<div />' } }],
  })
  await router.push(path)
  return mount(
    {
      components: { LeaveForPlaceReport, RouterLink },
      setup: () => ({ to, heading, nothingToLose }),
      template: `
        <h1>{{ heading }}</h1>
        <LeaveForPlaceReport :to="to" county="Shelby County, TN" :nothing-to-lose="nothingToLose" v-slot="{ ask }">
          <RouterLink :to="to" data-testid="control" @click.capture="ask">Place report →</RouterLink>
        </LeaveForPlaceReport>`,
    },
    { global: { plugins: [router] }, attachTo: document.body },
  )
}

const panel = () => document.querySelector<HTMLElement>('[data-testid="leave-place"]')
const part = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!

async function press(key: string, init: KeyboardEventInit = {}): Promise<KeyboardEvent> {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
  ;(document.activeElement ?? document.body).dispatchEvent(event)
  await flushPromises()
  return event
}

async function open(w: Awaited<ReturnType<typeof mountAt>>): Promise<void> {
  await w.get('[data-testid="control"]').trigger('click')
  await flushPromises()
}

beforeEach(() => {
  document.body.innerHTML = ''
})

describe('LeaveForPlaceReport', () => {
  it('names the county, says what opens, and nothing has navigated', async () => {
    const w = await mountAt()
    expect(panel()).toBeNull()
    await open(w)
    expect(panel()!.querySelector('#leave-place-text')!.textContent!.replace(/\s+/g, ' ').trim()).toBe(
      'This opens a place report for Shelby County, TN: every source we have that covers it, checked at once. You will leave this page.',
    )
    expect(panel()!.querySelector('strong')!.textContent).toBe('Shelby County, TN')
    expect(router.currentRoute.value.fullPath).toBe(PAGE)
    // A Go is a link and is never filled; Stay is a button.
    expect(part('leave-place-continue').tagName).toBe('A')
    expect(part('leave-place-continue').className).not.toContain('--write')
    expect(part('leave-place-stay').tagName).toBe('BUTTON')
  })

  it('goes on Continue, carrying the page’s whole path and its heading', async () => {
    await open(await mountAt())
    part('leave-place-continue').click()
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/place')
    expect(router.currentRoute.value.query).toEqual({ geoid: '47157', from: PAGE, fromTitle: 'Flood risk' })
    expect(panel()).toBeNull()
  })

  it('promises only the set’s own sources from inside a set', async () => {
    await open(await mountAt('/sets/memphis?tab=counties', '/place?geoid=47157&set=memphis'))
    expect(panel()!.textContent).toContain('every source in this set that covers it')
  })

  it('goes without asking when there is nothing to lose, and still carries the way back', async () => {
    await open(await mountAt('/?layers=pct_Black', '/place?geoid=47157', 'U.S. Livability Index', true))
    expect(panel()).toBeNull()
    expect(router.currentRoute.value.path).toBe('/place')
    expect(router.currentRoute.value.query).toMatchObject({ from: '/?layers=pct_Black', fromTitle: 'the map' })
  })

  it('goes on Enter', async () => {
    await open(await mountAt())
    expect(document.activeElement).toBe(part('leave-place-continue'))
    await press('Enter')
    expect(router.currentRoute.value.path).toBe('/place')
  })

  it('does not take the held-down Enter that opened it for an answer', async () => {
    await open(await mountAt())
    expect((await press('Enter', { repeat: true })).defaultPrevented).toBe(true)
    expect(panel()).not.toBeNull()
    expect(router.currentRoute.value.fullPath).toBe(PAGE)
  })

  it('leaves Enter on Stay to Stay', async () => {
    await open(await mountAt())
    part('leave-place-stay').focus()
    expect((await press('Enter')).defaultPrevented).toBe(false)
    expect(router.currentRoute.value.fullPath).toBe(PAGE)
  })

  it.each([
    ['Escape', () => press('Escape')],
    ['Stay', async () => part('leave-place-stay').click()],
    ['a press outside', async () => part('leave-place-backdrop').click()],
  ])('stays on %s, with focus back on the control', async (_name, answer) => {
    const w = await mountAt()
    await open(w)
    await answer()
    await flushPromises()
    expect(panel()).toBeNull()
    expect(router.currentRoute.value.fullPath).toBe(PAGE)
    expect(document.activeElement).toBe(w.get('[data-testid="control"]').element)
    expect(document.body.style.overflow).toBe('')
  })

  it.each(['ctrlKey', 'metaKey'])('does not ask on a %s click: a new tab loses nothing', async key => {
    const w = await mountAt()
    const event = new MouseEvent('click', { bubbles: true, cancelable: true, [key]: true })
    // Read before jsdom would act on the link, and then stop it from trying.
    let prevented = true
    document.addEventListener('click', e => { prevented = e.defaultPrevented; e.preventDefault() }, { once: true })
    w.get('[data-testid="control"]').element.dispatchEvent(event)
    await flushPromises()
    expect(prevented).toBe(false)
    expect(panel()).toBeNull()
    expect(router.currentRoute.value.fullPath).toBe(PAGE)
  })

  it('keeps a way back the host already put in the link, and the set’s scope', async () => {
    const to = '/place?geoid=47157&from=%2F%3Flayers%3Dpct_Black&fromTitle=Shelby+County%2C+TN'
    await open(await mountAt('/', to))
    expect(part('leave-place-continue').getAttribute('href')).toBe(to)
  })

  it('calls the public map "the map", whose heading is the site’s name', async () => {
    await open(await mountAt('/?layers=pct_Black', '/place?geoid=47157', 'U.S. Livability Index'))
    part('leave-place-continue').click()
    await flushPromises()
    expect(router.currentRoute.value.query).toMatchObject({ from: '/?layers=pct_Black', fromTitle: 'the map' })
  })

  it('falls back to the bare page when the full path is longer than a way back may be', async () => {
    await open(await mountAt(`/library/flood?q=${'a'.repeat(600)}`))
    part('leave-place-continue').click()
    await flushPromises()
    expect(router.currentRoute.value.query.from).toBe('/library/flood')
  })
})
