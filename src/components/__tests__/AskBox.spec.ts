import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createRouter, createMemoryHistory, type Router } from 'vue-router'

// The network is the only thing faked: MW-6's claim is about what goes in the
// request body, so the real `askLibrary` has to be the thing building it.
vi.mock('@/lib/apiBase', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/apiBase')>()
  return { ...actual, internalFetch: vi.fn() }
})

import { internalFetch } from '@/lib/apiBase'
import { recentQuestions } from '@/lib/ask'
import type { PaneContext } from '@/lib/libraryChat'
import AskBox from '../AskBox.vue'

const mockedFetch = vi.mocked(internalFetch)

const VIEW: PaneContext = {
  layers: [{ id: 'internal-data-centers' }],
  filters: [],
  states: [],
  limit: null,
  county: null,
  entity: { layerId: 'internal-data-centers', label: 'Memphis Depot' },
  viewport: { center: [-90.049, 35.1495], zoom: 11 },
}

const ANSWER = {
  answer: 'Nine of them sit in Shelby County [1].',
  sources: [
    {
      n: 1,
      slug: 'data-centers',
      kind: 'dataset',
      title: 'Data centers',
      href: '/library/data-centers',
      snippet: 'One row each.',
      cited: true,
    },
  ],
  queries: [],
  read: { pages: 0, datasets: 1, documents: 0, notes: 0 },
}

function jsonResponse(status: number, body: unknown): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response
}

/** The JSON body of the one request that went out. */
function sentBody(): Record<string, any> {
  const [, init] = mockedFetch.mock.calls[0] as [string, RequestInit]
  return JSON.parse(String(init.body))
}

let router: Router
async function mountBox(props: Record<string, unknown> = {}) {
  router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/:pathMatch(.*)*', component: { template: '<div />' } }],
  })
  await router.push('/kb')
  await router.isReady()
  return mount(AskBox, { props, global: { plugins: [router] } })
}

beforeEach(() => {
  mockedFetch.mockReset()
  localStorage.clear()
})

afterEach(() => {
  localStorage.clear()
})

describe('AskBox (P5-41)', () => {
  it('routes to /ask with the typed question when the form is submitted', async () => {
    const w = await mountBox()
    await w.get('[data-testid="ask-input"]').setValue('which organizations in Georgia do land trusts?')
    await w.get('[data-testid="ask-box"]').trigger('submit')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/ask')
    expect(router.currentRoute.value.query).toEqual({ q: 'which organizations in Georgia do land trusts?' })
    w.unmount()
  })

  it('carries a dataset hint into the query so the answer knows which table', async () => {
    const w = await mountBox({ dataset: 'organizations' })
    await w.get('[data-testid="ask-input"]').setValue('how many rows?')
    await w.get('[data-testid="ask-box"]').trigger('submit')
    await flushPromises()
    expect(router.currentRoute.value.query).toEqual({ q: 'how many rows?', dataset: 'organizations' })
    w.unmount()
  })

  it('trims the question, clears the box, and emits what was asked', async () => {
    const w = await mountBox()
    await w.get('[data-testid="ask-input"]').setValue('  spaced out  ')
    await w.get('[data-testid="ask-box"]').trigger('submit')
    await flushPromises()
    expect(router.currentRoute.value.query.q).toBe('spaced out')
    expect(w.emitted('ask')).toEqual([['spaced out']])
    expect((w.get('[data-testid="ask-input"]').element as HTMLInputElement).value).toBe('')
    w.unmount()
  })

  it('does nothing for an empty or whitespace-only question, and disables the button', async () => {
    const w = await mountBox()
    expect(w.get('[data-testid="ask-submit"]').attributes('disabled')).toBeDefined()
    await w.get('[data-testid="ask-box"]').trigger('submit')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/kb')
    await w.get('[data-testid="ask-input"]').setValue('   ')
    await w.get('[data-testid="ask-box"]').trigger('submit')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/kb')
    w.unmount()
  })

  it('takes a custom placeholder and label for the host surface', async () => {
    const w = await mountBox({ placeholder: 'Ask about this data…', label: 'Ask about this data' })
    const input = w.get('[data-testid="ask-input"]')
    expect(input.attributes('placeholder')).toBe('Ask about this data…')
    expect(input.attributes('aria-label')).toBe('Ask about this data')
    w.unmount()
  })
})

/**
 * MW-6. A question asked beside an open map pane is a question about what is
 * on that pane — and routing it to `/chat` threw exactly that away, because
 * the conversation page sends ITS pane, which is shut. Given a view, this box
 * answers in place with the view in the request.
 */
describe('AskBox — asking beside a map (MW-6)', () => {
  it('posts the question with the view instead of routing away', async () => {
    mockedFetch.mockResolvedValue(jsonResponse(200, ANSWER))
    const w = await mountBox({ view: VIEW, dataset: 'data-centers' })
    await w.get('[data-testid="ask-input"]').setValue('how many are in Shelby County?')
    await w.get('[data-testid="ask-box"]').trigger('submit')
    await flushPromises()

    expect(mockedFetch).toHaveBeenCalledTimes(1)
    expect(mockedFetch.mock.calls[0][0]).toBe('/api/library/ask')
    expect(sentBody()).toEqual({
      question: 'how many are in Shelby County?',
      dataset: 'data-centers',
      view: VIEW,
    })
    // The host page and its map stay where they are.
    expect(router.currentRoute.value.path).toBe('/kb')
    w.unmount()
  })

  it('shows the answer and its sources under the box', async () => {
    mockedFetch.mockResolvedValue(jsonResponse(200, ANSWER))
    const w = await mountBox({ view: VIEW })
    await w.get('[data-testid="ask-input"]').setValue('how many?')
    await w.get('[data-testid="ask-box"]').trigger('submit')
    await flushPromises()

    expect(w.get('[data-testid="ask-answer"]').text()).toContain('Nine of them sit in Shelby County')
    expect(w.get('[data-testid="ask-answer-sources"]').text()).toContain('Data centers')
    expect(w.emitted('answer')).toHaveLength(1)
    w.unmount()
  })

  it('says what went wrong in a sentence a reader can act on', async () => {
    mockedFetch.mockResolvedValue(jsonResponse(429, { error: 'slow down' }))
    const w = await mountBox({ view: VIEW })
    await w.get('[data-testid="ask-input"]').setValue('how many?')
    await w.get('[data-testid="ask-box"]').trigger('submit')
    await flushPromises()

    expect(w.get('[data-testid="ask-error"]').text()).toBe(
      'That is a lot of questions at once. Wait a minute, then ask again.',
    )
    expect(w.find('[data-testid="ask-answer"]').exists()).toBe(false)
    w.unmount()
  })

  it('routes as it always did when the host has no map open', async () => {
    const w = await mountBox({ view: null, dataset: 'data-centers' })
    await w.get('[data-testid="ask-input"]').setValue('how many?')
    await w.get('[data-testid="ask-box"]').trigger('submit')
    await flushPromises()

    expect(mockedFetch).not.toHaveBeenCalled()
    expect(router.currentRoute.value.path).toBe('/ask')
    w.unmount()
  })
})

describe('AskBox — what the button says, and what it remembers', () => {
  it('says it goes to Chat when it does, and is remembered for "Insert citation"', async () => {
    localStorage.clear()
    const w = await mountBox({ view: null, dataset: 'data-centers' })
    expect(w.get('[data-testid="ask-submit"]').text()).toBe('Ask in Chat →')
    expect(w.get('[data-testid="ask-submit"]').classes()).not.toContain('blo-act--write')
    await w.get('[data-testid="ask-input"]').setValue('how many?')
    await w.get('[data-testid="ask-box"]').trigger('submit')
    expect(recentQuestions()).toMatchObject([{ q: 'how many?', dataset: 'data-centers' }])
    w.unmount()
  })
})

describe('AskBox — the placeholder (MW-6)', () => {
  it('reads "Ask about this data, or <summary>" when a summary is given', async () => {
    const w = await mountBox({
      placeholder: 'Ask about this data…',
      contextSummary: 'data centers (FracTracker)',
    })
    expect(w.get('[data-testid="ask-input"]').attributes('placeholder')).toBe(
      'Ask about this data, or data centers (FracTracker)',
    )
    w.unmount()
  })

  it('falls back to the host’s own placeholder when the map has nothing to say', async () => {
    const w = await mountBox({ placeholder: 'Ask about this data…', contextSummary: '  ' })
    expect(w.get('[data-testid="ask-input"]').attributes('placeholder')).toBe(
      'Ask about this data…',
    )
    w.unmount()
  })

  it('falls back to the library line when the host wrote no placeholder either', async () => {
    const w = await mountBox()
    expect(w.get('[data-testid="ask-input"]').attributes('placeholder')).toBe(
      'Ask a question about the library…',
    )
    w.unmount()
  })
})
