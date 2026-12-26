import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { createRouter, createMemoryHistory, type Router } from 'vue-router'

import { mapboxStubModule, lastStubMap, resetMapboxStub, StubMap } from '@/testing/mapboxStub'

// P6-10: the map pane is a real map now. mapbox-gl needs a WebGL canvas, so
// the page gets the stand-in and the county files get a stubbed `fetch`.
vi.mock('mapbox-gl', () => mapboxStubModule())

vi.mock('@/lib/internalLayers', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/internalLayers')>()
  return { ...actual, sharedManifest: vi.fn().mockResolvedValue([]) }
})

vi.mock('@/lib/views', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/views')>()
  return { ...actual, fetchView: vi.fn() }
})

vi.mock('@/lib/libraryChat', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/libraryChat')>()
  return {
    ...actual,
    listChats: vi.fn(),
    createChat: vi.fn(),
    getChat: vi.fn(),
    renameChat: vi.fn(),
    archiveChat: vi.fn(),
    confirmAction: vi.fn(),
    sendMessage: vi.fn(),
  }
})

vi.mock('@/lib/ask', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/ask')>()
  return { ...actual, saveAnswerAsNote: vi.fn(), saveAnswerAsPage: vi.fn(), addAnswerToPage: vi.fn() }
})

vi.mock('@/lib/libraryCatalog', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/libraryCatalog')>()
  return { ...actual, fetchCatalog: vi.fn() }
})

// P11-9: the scope chip names the set, so the page reads one.
vi.mock('@/lib/workingSets', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/workingSets')>()
  return { ...actual, fetchWorkingSet: vi.fn() }
})

// KbNav sits at the top of every internal page and reaches the shortlist,
// which registers a logout hook.
vi.mock('@/composables/useAuth', () => ({
  useAuth: () => ({ internalUser: { value: { username: 'dev', role: 'admin' } } }),
  registerLogoutHook: vi.fn(),
}))

import {
  listChats,
  createChat,
  getChat,
  renameChat,
  archiveChat,
  confirmAction,
  sendMessage,
  ChatStreamError,
  type Chat,
  type ChatEvent,
  type ChatMessage,
  type ChatServed,
  type ChatToolCall,
} from '@/lib/libraryChat'
import { fetchView } from '@/lib/views'
import { fetchWorkingSet } from '@/lib/workingSets'
import { saveAnswerAsNote, saveAnswerAsPage } from '@/lib/ask'
import { fetchCatalog, type CatalogEntry } from '@/lib/libraryCatalog'
import { resetCountyDataCache } from '@/composables/useMapData'
import { stubCountyDataFetch, type CountyDataFetchStub } from '@/testing/countyData'
import DATASETS from '@/config/datasetsManifest.generated.json'
import ChatView from '../ChatView.vue'
// jsdom has no matchMedia; `usePhoneLayout` reads it to decide whether the
// thread list is a column or one select, and `MAP_PANE_QUERY` reads it to
// decide whether this viewport can hold a map pane at all (P6-10). The stub
// is shared with the "Show on map" pages (P6-14).
import { stubViewportWidth, restoreViewport } from '@/testing/viewport'

const mockedFetchView = vi.mocked(fetchView)
const mockedList = vi.mocked(listChats)
const mockedCreate = vi.mocked(createChat)
const mockedGet = vi.mocked(getChat)
const mockedRename = vi.mocked(renameChat)
const mockedArchive = vi.mocked(archiveChat)
const mockedConfirm = vi.mocked(confirmAction)
const mockedSend = vi.mocked(sendMessage)
const mockedWorkingSet = vi.mocked(fetchWorkingSet)
const mockedSaveNote = vi.mocked(saveAnswerAsNote)
const mockedSavePage = vi.mocked(saveAnswerAsPage)
const mockedCatalog = vi.mocked(fetchCatalog)

const THREAD: Chat = { id: 1, title: 'Shelby follow-up', createdAt: '2026-09-20T10:00:00Z', updatedAt: '2026-09-20T10:00:00Z' }

const CITATION = {
  n: 1,
  slug: 'parcels',
  kind: 'dataset',
  title: 'Parcels',
  href: '/library/parcels',
  snippet: 'One row per parcel.',
  cited: true,
}

const PROPOSAL: ChatToolCall = {
  id: 'a1',
  tool: 'create_note',
  kind: 'write',
  status: 'proposed',
  summary: 'Write a note “Shelby follow-up”',
  args: { title: 'Shelby follow-up', body: 'Three parcels.' },
}

let router: Router

async function mountView(path = '/chat'): Promise<VueWrapper> {
  router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/chat', component: ChatView },
      { path: '/:pathMatch(.*)*', component: { template: '<div />' } },
    ],
  })
  await router.push(path)
  await router.isReady()
  const wrapper = mount(ChatView, { global: { plugins: [router] } })
  await flushPromises()
  return wrapper
}

/**
 * `sendMessage` as the page sees it: scripted events, then done.
 *
 * `served` (P16-13) is optional and additive — every existing case leaves it
 * out and gets the same `done` it always did; the provenance case below is
 * the only one that passes it.
 */
function streams(events: ChatEvent[], served?: ChatServed): void {
  mockedSend.mockImplementation(async (_chatId, _text, onEvent) => {
    for (const event of events) onEvent(event)
    return { type: 'done', chatId: 1, messageId: 9, userMessageId: 8, ...(served ? { served } : {}) }
  })
}

async function type(wrapper: VueWrapper, text: string): Promise<void> {
  const box = wrapper.get('[data-testid="chat-input"]')
  await box.setValue(text)
  await wrapper.get('[data-testid="chat-composer"]').trigger('submit')
  await flushPromises()
}

/** What the page asked `fetch` for, so a test can prove it did not. */
let network: CountyDataFetchStub

/**
 * Wait for the canvas to exist. `MapCanvas` is loaded on demand
 * (`defineAsyncComponent`), so the import, the mount and the map all land
 * over a few ticks — then its `load` handler is what adds the counties.
 */
async function settleMap(): Promise<void> {
  // The page's `import()` is real I/O the first time: await it here so the
  // rest is microtasks. (That the page defers it at all is the point — the
  // test above proves nothing is fetched until it does.)
  await import('@/components/MapCanvas.vue')
  for (let i = 0; i < 20 && StubMap.instances.length === 0; i++) await flushPromises()
  await lastStubMap().fire('load')
  await flushPromises()
}

/** Open the pane and let the async component and its county files land. */
async function openPane(wrapper: VueWrapper): Promise<void> {
  await wrapper.get('[data-testid="chat-pane-open"]').trigger('click')
  await settleMap()
}

beforeEach(() => {
  // A phone stub from one case must not decide the layout of the next.
  restoreViewport()
  resetMapboxStub()
  resetCountyDataCache()
  network = stubCountyDataFetch()
  for (const mock of [mockedList, mockedCreate, mockedGet, mockedRename, mockedArchive, mockedConfirm, mockedSend, mockedSaveNote, mockedCatalog]) {
    mock.mockReset()
  }
  mockedList.mockResolvedValue([])
  mockedGet.mockResolvedValue({ chat: THREAD, messages: [] })
  mockedCreate.mockResolvedValue(THREAD)
  mockedCatalog.mockResolvedValue([{ slug: 'georgia', title: 'Georgia', kind: 'wiki' } as CatalogEntry])
})

afterEach(() => {
  vi.unstubAllGlobals()
})

/**
 * P6-10. The pane is the same `MapCanvas` the public map wraps, mounted here
 * with no chrome around it: closed until asked for, desktop only, and the
 * four map tools run against it client-side while every library tool stays on
 * the server.
 */
describe('ChatView — the map pane (P6-10)', () => {
  it('fetches no county file until the pane is opened', async () => {
    stubViewportWidth(1280)
    const wrapper = await mountView()

    expect(wrapper.find('[data-testid="chat-pane"]').exists()).toBe(false)
    expect(network.urls.filter(url => url.startsWith('/datasets/build/'))).toEqual([])

    await openPane(wrapper)

    expect(wrapper.find('[data-testid="chat-pane"]').exists()).toBe(true)
    expect(network.urls).toContain(DATASETS.counties)
    expect(network.urls).toContain(DATASETS.countyData)
    wrapper.unmount()
  })

  it('opens and closes, and takes its map with it when it closes', async () => {
    stubViewportWidth(1280)
    const wrapper = await mountView()
    await openPane(wrapper)
    const map = lastStubMap()
    expect(map.getLayer('county-choropleth')).toBeTruthy()

    await wrapper.get('[data-testid="chat-pane-close"]').trigger('click')
    await flushPromises()

    expect(wrapper.find('[data-testid="chat-pane"]').exists()).toBe(false)
    expect(map.removed).toBe(true)
    wrapper.unmount()
  })

  it('names the layer the pane is showing', async () => {
    stubViewportWidth(1280)
    const wrapper = await mountView()
    await openPane(wrapper)
    expect(wrapper.get('[data-testid="chat-pane-layer"]').text()).toBe('BLO Livability Index')
    wrapper.unmount()
  })

  it('offers no pane on a phone — two WebGL contexts are not a phone\'s business', async () => {
    stubViewportWidth(390)
    const wrapper = await mountView()
    expect(wrapper.find('[data-testid="chat-pane-open"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="chat-pane"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('runs the assistant\'s show_layer against the pane, opening it if it is shut', async () => {
    stubViewportWidth(1280)
    mockedList.mockResolvedValue([THREAD])
    streams([
      {
        type: 'tool_call',
        phase: 'started',
        call: {
          id: 'm1',
          tool: 'show_layer',
          kind: 'client',
          status: 'running',
          summary: 'Showed Percent Black on the map',
          args: { layerId: 'pct_Black', on: true },
        },
      },
      { type: 'text', text: 'Shelby is in the top decile.' },
    ])
    const wrapper = await mountView()
    expect(wrapper.find('[data-testid="chat-pane"]').exists()).toBe(false)

    await type(wrapper, 'show me percent Black')
    // The canvas mounts because of the tool call, then runs it.
    await settleMap()

    expect(wrapper.find('[data-testid="chat-pane"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="chat-pane-layer"]').text()).toBe('Percent Black')
    expect(lastStubMap().getLayer('county-choropleth')?.visibility).toBe('visible')
    wrapper.unmount()
  })

  it('leaves the library tools alone — they ran on the server already', async () => {
    stubViewportWidth(1280)
    mockedList.mockResolvedValue([THREAD])
    streams([
      {
        type: 'tool_call',
        phase: 'started',
        call: { id: 'r1', tool: 'search_library', kind: 'read', status: 'running', summary: 'Searched the library' },
      },
      { type: 'text', text: 'Six results.' },
    ])
    const wrapper = await mountView()

    await type(wrapper, 'what do we hold on Shelby?')

    // No map was built and no county file was asked for: a read tool is news.
    expect(wrapper.find('[data-testid="chat-pane"]').exists()).toBe(false)
    expect(network.urls.filter(url => url.startsWith('/datasets/build/'))).toEqual([])
    wrapper.unmount()
  })
})

describe('ChatView arriving with ?q= (P6-5: the Ask boxes land here)', () => {
  it('starts a new thread with the question at once and drops the query from the URL', async () => {
    mockedList.mockResolvedValue([THREAD])
    streams([{ type: 'text', text: 'Two sources cover it.' }])
    const w = await mountView('/chat?q=what%20floods%20Shelby')
    expect(mockedCreate).toHaveBeenCalledWith({ message: 'what floods Shelby' })
    expect(mockedSend).toHaveBeenCalledWith(
      1,
      'what floods Shelby',
      expect.any(Function),
      expect.anything(),
      '',
      expect.any(Boolean),
      // P14-3: null unless the pane is open.
      null,
    )
    // The newest existing thread is NOT opened over the top of the new one.
    expect(mockedGet).not.toHaveBeenCalled()
    expect(router.currentRoute.value.fullPath).toBe('/chat')
    expect(w.text()).toContain('Two sources cover it.')
  })

  it('ignores an empty q and opens the newest thread as usual', async () => {
    mockedList.mockResolvedValue([THREAD])
    mockedGet.mockResolvedValue({ chat: THREAD, messages: [] })
    await mountView('/chat?q=%20')
    expect(mockedCreate).not.toHaveBeenCalled()
    expect(mockedGet).toHaveBeenCalledWith(1)
  })
})

describe('ChatView (P6-7b) — the page', () => {
  it('offers New chat when there are no conversations yet', async () => {
    const wrapper = await mountView()
    expect(wrapper.get('[data-testid="chat-threads-empty"]').text()).toContain('No conversations yet')
    expect(mockedGet).not.toHaveBeenCalled()

    await wrapper.get('[data-testid="chat-new"]').trigger('click')
    await flushPromises()
    expect(mockedCreate).toHaveBeenCalled()
    expect(wrapper.findAll('[data-testid="chat-thread"]')).toHaveLength(1)
    expect(wrapper.get('[data-testid="chat-title"]').text()).toBe('Shelby follow-up')
    wrapper.unmount()
  })

  it('opens the most recent conversation on arrival', async () => {
    mockedList.mockResolvedValue([THREAD])
    mockedGet.mockResolvedValue({
      chat: THREAD,
      messages: [
        { id: 1, role: 'user', text: 'what is in Shelby?', toolCalls: [], citations: [], createdAt: 'a' },
        { id: 2, role: 'assistant', text: 'Three parcels [1].', toolCalls: [], citations: [CITATION], createdAt: 'b' },
      ] as ChatMessage[],
    })
    const wrapper = await mountView()
    expect(mockedGet).toHaveBeenCalledWith(1)
    expect(wrapper.findAll('[data-testid="chat-message"]')).toHaveLength(2)
    expect(wrapper.get('[data-testid="chat-user-text"]').text()).toBe('what is in Shelby?')
    wrapper.unmount()
  })

  it('keeps the map pane closed and weightless until it is asked for (P6-10)', async () => {
    const wrapper = await mountView()
    expect(wrapper.find('[data-testid="chat-pane"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('shows the threads as one select on a phone', async () => {
    mockedList.mockResolvedValue([THREAD, { ...THREAD, id: 2, title: 'Flood risk' }])
    stubViewportWidth(390)
    const wrapper = await mountView()
    expect(wrapper.find('[data-testid="chat-thread"]').exists()).toBe(false)
    const select = wrapper.get('[data-testid="chat-threads-select"]')
    expect(select.findAll('option')).toHaveLength(2)

    await select.setValue('2')
    await flushPromises()
    expect(mockedGet).toHaveBeenLastCalledWith(2)
    wrapper.unmount()
  })

  it('renames a thread inline and archives it behind an inline confirm', async () => {
    mockedList.mockResolvedValue([THREAD])
    mockedRename.mockResolvedValue({ ...THREAD, title: 'Shelby parcels' })
    mockedArchive.mockResolvedValue(undefined)
    const wrapper = await mountView()

    await wrapper.get('[data-testid="chat-rename"]').trigger('click')
    await wrapper.get('[data-testid="chat-rename-input"]').setValue('Shelby parcels')
    await wrapper.get('[data-testid="chat-rename-save"]').trigger('click')
    await flushPromises()
    expect(mockedRename).toHaveBeenCalledWith(1, 'Shelby parcels')

    // Archiving asks on the row — never window.confirm.
    await wrapper.get('[data-testid="chat-archive"]').trigger('click')
    expect(wrapper.get('[data-testid="chat-archive-ask"]').text()).toBe('Archive “Shelby parcels”? You will not be able to open it again here.')
    expect(mockedArchive).not.toHaveBeenCalled()
    await wrapper.get('[data-testid="chat-archive-confirm"]').trigger('click')
    await flushPromises()
    expect(mockedArchive).toHaveBeenCalledWith(1)
    expect(wrapper.findAll('[data-testid="chat-thread"]')).toHaveLength(0)
    wrapper.unmount()
  })
})

describe('ChatView (P6-7b) — a turn', () => {
  it('shows the question, the live answer, and its citations', async () => {
    mockedList.mockResolvedValue([THREAD])
    streams([{ type: 'text', text: 'Three parcels are in Shelby **County** [1].' }, { type: 'citations', citations: [CITATION] }])
    const wrapper = await mountView()

    await type(wrapper, 'what is in Shelby?')
    expect(mockedSend).toHaveBeenCalledWith(
      1,
      'what is in Shelby?',
      expect.any(Function),
      expect.any(Object),
      '',
      expect.any(Boolean),
      // P14-3: null unless the pane is open.
      null,
    )
    expect(wrapper.get('[data-testid="chat-user-text"]').text()).toBe('what is in Shelby?')
    expect(wrapper.get('[data-testid="chat-answer"]').html()).toContain('<strong>County</strong>')
    expect(wrapper.get('[data-testid="chat-citations"]').text()).toContain('Where this came from')
    expect(wrapper.get('[data-testid="chat-citation"]').text()).toContain('Parcels')
    wrapper.unmount()
  })

  it('shows the answer building while it streams, with the composer held', async () => {
    mockedList.mockResolvedValue([THREAD])
    let emit!: (event: ChatEvent) => void
    let finish!: () => void
    mockedSend.mockImplementation(
      (_chatId, _text, onEvent) =>
        new Promise(resolve => {
          emit = onEvent
          finish = () => resolve({ type: 'done', chatId: 1, messageId: 9, userMessageId: 8 })
        }),
    )
    const wrapper = await mountView()
    await type(wrapper, 'what is in Shelby?')

    expect(wrapper.get('[data-testid="chat-thinking"]').text()).toContain('Reading the library')
    expect(wrapper.get<HTMLTextAreaElement>('[data-testid="chat-input"]').element.disabled).toBe(true)

    emit({ type: 'text', text: 'Three parcels.' })
    await flushPromises()
    expect(wrapper.get('[data-testid="chat-answer"]').text()).toBe('Three parcels.')

    finish()
    await flushPromises()
    expect(wrapper.get<HTMLTextAreaElement>('[data-testid="chat-input"]').element.disabled).toBe(false)
    wrapper.unmount()
  })

  it('shows a tool call as a collapsed line that opens', async () => {
    mockedList.mockResolvedValue([THREAD])
    const call: ChatToolCall = { id: 'c1', tool: 'search_library', kind: 'read', status: 'running', summary: 'Searched the library for “Shelby”' }
    streams([
      { type: 'tool_call', phase: 'started', call },
      { type: 'tool_call', phase: 'finished', call: { ...call, status: 'done', summary: 'Searched the library for “Shelby” · 6 results' } },
      { type: 'text', text: 'Three parcels.' },
    ])
    const wrapper = await mountView()
    await type(wrapper, 'what is in Shelby?')

    const line = wrapper.get('[data-testid="chat-tool-summary"]')
    expect(line.text()).toBe('Searched the library for “Shelby” · 6 results')
    expect(wrapper.find('[data-testid="chat-tool-detail"]').exists()).toBe(false)
    await line.trigger('click')
    expect(wrapper.get('[data-testid="chat-tool-detail"]').text()).toContain('search_library')
    wrapper.unmount()
  })

  /**
   * P16-9 — a turn that went to the web.
   *
   * Two read lines above the answer, the search line opening onto its leads,
   * and the one citation that leaves the app rendered as a link out rather
   * than as a route this app would fail to resolve.
   */
  it('renders a web search, a page read, and a citation that leaves the app', async () => {
    mockedList.mockResolvedValue([THREAD])
    const search: ChatToolCall = {
      id: 'w1',
      tool: 'web_search',
      kind: 'read',
      status: 'done',
      summary: 'Searched the web for “heirs property relending program” · 2 results',
      result: {
        columns: ['title', 'url', 'snippet'],
        rows: [
          { title: 'Heirs Property Relending Program', url: 'https://www.farmers.gov/heirs', snippet: 'Loans to resolve ownership.' },
        ],
        total: 2,
      },
    }
    const read: ChatToolCall = {
      id: 'w2',
      tool: 'fetch_page',
      kind: 'read',
      status: 'done',
      summary: 'Read farmers.gov — Heirs Property Relending Program · 1,400 words',
    }
    const webCitation = {
      n: 2,
      slug: 'farmers.gov',
      kind: 'web',
      title: 'Heirs Property Relending Program',
      href: 'https://www.farmers.gov/heirs',
      url: 'https://www.farmers.gov/heirs',
      snippet: 'The second round of lending began in March 2026.',
      cited: true,
    }
    streams([
      { type: 'tool_call', phase: 'started', call: { ...search, status: 'running' } },
      { type: 'tool_call', phase: 'finished', call: search },
      { type: 'tool_call', phase: 'started', call: { ...read, status: 'running' } },
      { type: 'tool_call', phase: 'finished', call: read },
      { type: 'text', text: 'The second round began in March 2026 [2].' },
      { type: 'citations', citations: [CITATION, webCitation] },
    ])
    const wrapper = await mountView()
    await type(wrapper, 'what is the status of the relending programme?')

    const lines = wrapper.findAll('[data-testid="chat-tool-summary"]').map(n => n.text())
    expect(lines).toEqual([search.summary, read.summary])
    // Above the answer, in the order they happened.
    const html = wrapper.html()
    expect(html.indexOf(read.summary)).toBeLessThan(html.indexOf('data-testid="chat-answer"'))

    // The search line opens onto its leads, each url a link out.
    await wrapper.get('[data-testid="chat-result-toggle"]').trigger('click')
    const cell = wrapper.get('[data-testid="chat-result-rows"] a')
    expect(cell.attributes('href')).toBe('https://www.farmers.gov/heirs')
    expect(cell.attributes('rel')).toContain('noopener')

    // Two citations: the library one routes, the web one leaves.
    const citations = wrapper.findAll('[data-testid="chat-citation"]')
    expect(citations).toHaveLength(2)
    expect(citations[0].get('a').attributes('href')).toBe('/library/parcels')
    const external = citations[1].get('a')
    expect(external.attributes('href')).toBe('https://www.farmers.gov/heirs')
    expect(external.attributes('target')).toBe('_blank')
    expect(external.attributes('rel')).toContain('noopener')
    expect(external.text()).toBe('Heirs Property Relending Program')
    wrapper.unmount()
  })

  /**
   * P16-13, requirement 4 — the provider is invisible everywhere except one
   * line. Same tool call, same proposal, same answer, same citation,
   * streamed twice with only `done.served` changed; everything but the
   * provenance line must render identically.
   */
  it('changes nothing in the transcript between providers but the provenance line', async () => {
    mockedList.mockResolvedValue([THREAD])
    // A fresh empty array per call, not the one literal `beforeEach` hands
    // every test: this is the one case that mounts the page twice, and
    // `useLibraryChat`'s `messages.value = stored` would otherwise alias
    // both pages onto the SAME array object `mockResolvedValue` keeps
    // returning, so the second page's turn would append to the first's.
    mockedGet.mockImplementation(async () => ({ chat: THREAD, messages: [] }))
    const call: ChatToolCall = {
      id: 'c1',
      tool: 'search_library',
      kind: 'read',
      status: 'done',
      summary: 'Searched the library for “Shelby” · 6 results',
    }
    const events: ChatEvent[] = [
      { type: 'tool_call', phase: 'started', call: { ...call, status: 'running' } },
      { type: 'tool_call', phase: 'finished', call },
      { type: 'proposed_action', action: PROPOSAL },
      { type: 'text', text: 'Three parcels are in Shelby **County** [1].' },
      { type: 'citations', citations: [CITATION] },
    ]
    const servedByAnthropic: ChatServed = {
      model: 'claude-sonnet-5',
      provider: 'anthropic',
      servedModel: 'claude-sonnet-5',
      servedProvider: 'anthropic',
      fellBack: false,
    }
    const servedByCoop: ChatServed = {
      model: 'tinfoil/deepseek-v4-1-flash',
      provider: 'coop',
      servedModel: 'tinfoil/deepseek-v4-1-flash',
      servedProvider: 'coop',
      fellBack: false,
    }

    async function turn(served: ChatServed): Promise<VueWrapper> {
      streams(events, served)
      const wrapper = await mountView()
      await type(wrapper, 'what is in Shelby?')
      return wrapper
    }

    const onAnthropic = await turn(servedByAnthropic)
    const onCoop = await turn(servedByCoop)

    const transcript = (wrapper: VueWrapper) => ({
      toolLines: wrapper.findAll('[data-testid="chat-tool-summary"]').map(n => n.text()),
      proposalSummary: wrapper.get('[data-testid="chat-proposal-summary"]').text(),
      proposalArgs: wrapper.get('[data-testid="chat-proposal-args"]').text(),
      answer: wrapper.get('[data-testid="chat-answer"]').html(),
      citations: wrapper.findAll('[data-testid="chat-citation"]').map(n => n.text()),
    })

    expect(transcript(onAnthropic)).toEqual(transcript(onCoop))
    expect(onAnthropic.get('[data-testid="chat-provenance"]').text()).toBe('Answered by Claude Sonnet 5 via Anthropic')
    expect(onCoop.get('[data-testid="chat-provenance"]').text()).toBe('Answered by DeepSeek v4.1 Flash via Inference Co-op')

    onAnthropic.unmount()
    onCoop.unmount()
  })

  it('aborts the stream when Stop is pressed, keeping what arrived', async () => {
    mockedList.mockResolvedValue([THREAD])
    mockedSend.mockImplementation(
      (_chatId, _text, onEvent, signal) =>
        new Promise((_resolve, reject) => {
          onEvent({ type: 'text', text: 'Three parcels' })
          signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
        }),
    )
    const wrapper = await mountView()
    await type(wrapper, 'what is in Shelby?')

    await wrapper.get('[data-testid="chat-stop"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="chat-answer"]').text()).toBe('Three parcels')
    expect(wrapper.get('[data-testid="chat-stopped"]').text()).toBe('Stopped.')
    expect(wrapper.find('[data-testid="chat-stop"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="chat-error"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('renders the honesty line as the answer and tells an admin why (P5-75)', async () => {
    mockedList.mockResolvedValue([THREAD])
    const honesty = 'The answering service is unavailable right now. Please try again in a minute.'
    mockedSend.mockImplementation(async (_chatId, _text, onEvent) => {
      onEvent({ type: 'text', text: honesty })
      throw new ChatStreamError(honesty, 'refused', 12)
    })
    const wrapper = await mountView()
    await type(wrapper, 'what is in Shelby?')

    expect(wrapper.get('[data-testid="chat-answer"]').text()).toBe(honesty)
    expect(wrapper.get('[data-testid="chat-error"]').text()).toBe('The model refused the key — check billing or the key.')
    wrapper.unmount()
  })

  it('takes the question back when nothing was stored', async () => {
    mockedList.mockResolvedValue([THREAD])
    mockedSend.mockRejectedValue(new ChatStreamError('That answer could not be put together. Try again.'))
    const wrapper = await mountView()
    await type(wrapper, 'what is in Shelby?')

    expect(wrapper.findAll('[data-testid="chat-message"]')).toHaveLength(0)
    expect(wrapper.get('[data-testid="chat-error"]').text()).toContain('could not be put together')
    expect(wrapper.get<HTMLTextAreaElement>('[data-testid="chat-input"]').element.value).toBe('what is in Shelby?')
    wrapper.unmount()
  })
})

describe('ChatView (P6-7b) — a proposed write', () => {
  async function withProposal(): Promise<VueWrapper> {
    mockedList.mockResolvedValue([THREAD])
    streams([{ type: 'proposed_action', action: PROPOSAL }, { type: 'text', text: 'I can write that note.' }])
    const wrapper = await mountView()
    await type(wrapper, 'note that down')
    return wrapper
  }

  it('asks before running anything, showing the arguments that would run', async () => {
    const wrapper = await withProposal()
    const card = wrapper.get('[data-testid="chat-proposal"]')
    expect(card.text()).toContain('The assistant wants to:')
    expect(wrapper.get('[data-testid="chat-proposal-summary"]').text()).toBe('Write a note “Shelby follow-up”')
    expect(wrapper.get('[data-testid="chat-proposal-args"]').text()).toContain('Shelby follow-up')
    expect(mockedConfirm).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('runs it on the button that names the act, and appends the result to the thread', async () => {
    const wrapper = await withProposal()
    const confirmed: ChatToolCall = { ...PROPOSAL, status: 'confirmed', result: { slug: 'shelby', href: '/library/shelby' } }
    mockedConfirm.mockResolvedValue({
      ok: true,
      action: confirmed,
      message: { id: 20, role: 'tool', text: 'Write a note “Shelby follow-up” — done.\n{"slug":"shelby"}', toolCalls: [confirmed], citations: [], createdAt: 'c' },
    })

    expect(wrapper.get('[data-testid="chat-proposal-run"]').text()).toBe('Save the note')
    await wrapper.get('[data-testid="chat-proposal-run"]').trigger('click')
    await flushPromises()
    expect(mockedConfirm).toHaveBeenCalledWith(1, 'a1')
    expect(wrapper.get('[data-testid="chat-proposal-done"]').text()).toContain('Done.')
    // The outcome is a line, not the JSON the model reads.
    expect(wrapper.get('[data-testid="chat-outcome"]').text()).toBe('Write a note “Shelby follow-up” — done.')
    wrapper.unmount()
  })

  it('leaves the proposal alone on Not now, with its button still there', async () => {
    const wrapper = await withProposal()
    await wrapper.get('[data-testid="chat-proposal-dismiss"]').trigger('click')
    expect(mockedConfirm).not.toHaveBeenCalled()
    expect(wrapper.get('[data-testid="chat-proposal-dismissed"]').text()).toBe('Not done. It stays here if you change your mind.')
    expect(wrapper.find('[data-testid="chat-proposal-dismiss"]').exists()).toBe(false)
    // The sentence is true: the change can still be made.
    mockedConfirm.mockResolvedValue({ ok: true, action: { ...PROPOSAL, status: 'confirmed', result: {} } })
    await wrapper.get('[data-testid="chat-proposal-run"]').trigger('click')
    await flushPromises()
    expect(mockedConfirm).toHaveBeenCalledWith(1, 'a1')
    expect(wrapper.find('[data-testid="chat-proposal-done"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('says why a confirmed write was refused', async () => {
    const wrapper = await withProposal()
    mockedConfirm.mockResolvedValue({ ok: false, error: 'There is no page by that slug.', action: { ...PROPOSAL, status: 'failed' } })
    await wrapper.get('[data-testid="chat-proposal-run"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="chat-action-error"]').text()).toBe('There is no page by that slug.')
    expect(wrapper.get('[data-testid="chat-proposal-failed"]').text()).toContain('Nothing was changed')
    wrapper.unmount()
  })
})

describe('ChatView (P6-7b) — keeping an answer', () => {
  it("saves an answer as a note through Ask's own helper", async () => {
    mockedList.mockResolvedValue([THREAD])
    mockedSaveNote.mockResolvedValue({ slug: 'what-is-in-shelby', title: 'what is in Shelby?' } as CatalogEntry)
    streams([{ type: 'text', text: 'Three parcels [1].' }, { type: 'citations', citations: [CITATION] }])
    const wrapper = await mountView()
    await type(wrapper, 'what is in Shelby?')

    // P13-4: the three ways to keep an answer sit behind one decision now.
    await wrapper.get('[data-testid="chat-keep"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="chat-save-note"]').trigger('click')
    await flushPromises()
    // The question titles the note; the citations become its numbered sources.
    expect(mockedSaveNote).toHaveBeenCalledWith(
      'what is in Shelby?',
      expect.objectContaining({ answer: 'Three parcels [1].', sources: [CITATION] }),
    )
    expect(wrapper.get('[data-testid="chat-note-saved"]').text()).toContain('Saved')
    wrapper.unmount()
  })

  it('offers Open only when the answer produced an analysis', async () => {
    mockedList.mockResolvedValue([THREAD])
    streams([{ type: 'text', text: 'Three parcels [1].' }])
    const plain = await mountView()
    await type(plain, 'what is in Shelby?')
    expect(plain.find('[data-testid="chat-open"]').exists()).toBe(false)
    plain.unmount()

    streams([{ type: 'text', text: 'I ran it — [the comparison](/compare?geoids=13121,13089).' }])
    const analysis = await mountView()
    await type(analysis, 'compare Fulton with DeKalb')
    const open = analysis.get('[data-testid="chat-open"]')
    expect(open.attributes('href')).toBe('/compare?geoids=13121,13089')
    expect(open.attributes('aria-label')).toBe('Open the comparison')
    analysis.unmount()
  })

  it('lists pages to add the answer to', async () => {
    mockedList.mockResolvedValue([THREAD])
    streams([{ type: 'text', text: 'Three parcels [1].' }])
    const wrapper = await mountView()
    await type(wrapper, 'what is in Shelby?')

    await wrapper.get('[data-testid="chat-keep"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="chat-add-to-page"]').trigger('click')
    await flushPromises()
    expect(mockedCatalog).toHaveBeenCalledWith({ kind: 'wiki' })
    expect(wrapper.get('[data-testid="chat-page-option"]').text()).toBe('Georgia')
    wrapper.unmount()
  })
})

/**
 * P11-9 — a conversation that says what it is about.
 *
 * Scope that is not visible is scope nobody can account for: an answer drawn
 * from one set reads exactly like one drawn from the whole library.
 */
describe('ChatView scoped to a working set (P11-9)', () => {
  beforeEach(() => {
    mockedWorkingSet.mockResolvedValue({
      slug: 'memphis-redevelopment',
      name: 'Memphis redevelopment',
      members: [],
    } as never)
  })

  it('shows what it is asking about, and offers the set', async () => {
    const w = await mountView('/chat?set=memphis-redevelopment')
    expect(w.get('[data-testid="scope-chip"]').text()).toContain('Memphis redevelopment')
    expect(w.get('[data-testid="scope-open"]').attributes('href')).toBe('/sets/memphis-redevelopment')
  })

  it('sends the scope with the question', async () => {
    streams([{ type: 'text', text: 'ok' } as ChatEvent])
    const w = await mountView('/chat?set=memphis-redevelopment')
    await type(w, 'what is here?')
    await flushPromises()
    expect(mockedSend).toHaveBeenCalledWith(
      expect.any(Number),
      'what is here?',
      expect.any(Function),
      expect.anything(),
      'memphis-redevelopment',
      expect.any(Boolean),
      null,
    )
  })

  it('widens mid-conversation, and marks where it changed', async () => {
    const w = await mountView('/chat?set=memphis-redevelopment')
    expect(w.find('[data-testid="scope-mark"]').exists()).toBe(false)
    await w.get('[data-testid="scope-clear"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query.set).toBeUndefined()
    expect(w.find('[data-testid="scope-chip"]').exists()).toBe(false)
    // The turns above the mark were answered under the old scope, and the
    // transcript has to say so or they cannot be read back.
    expect(w.get('[data-testid="scope-mark"]').text()).toContain('Widened to the whole library')
  })

  it('does not mark the scope it ARRIVED with — that is a starting point', async () => {
    const w = await mountView('/chat?set=memphis-redevelopment')
    expect(w.findAll('[data-testid="scope-mark"]')).toHaveLength(0)
  })

  it('asks the whole library when nothing is scoped', async () => {
    const w = await mountView('/chat')
    expect(w.find('[data-testid="scope-chip"]').exists()).toBe(false)
  })
})

/**
 * P13-4 — the option that was missing.
 *
 * A lead asked the assistant to "pull a starter pack together", got a good
 * ten-item answer, and it stayed in the transcript. The controls offered a
 * NOTE, an append to a page that already existed, and Open. There was no way
 * to make a new page from an answer at all.
 */
describe('ChatView — keeping an answer as a new page (P13-4)', () => {
  it('makes a page named after the question, and links to it', async () => {
    mockedList.mockResolvedValue([THREAD])
    mockedSavePage.mockResolvedValue({ slug: 'what-is-in-shelby', title: 'what is in Shelby?' })
    streams([{ type: 'text', text: 'Three parcels [1].' }, { type: 'citations', citations: [CITATION] }])
    const wrapper = await mountView()
    await type(wrapper, 'what is in Shelby?')

    await wrapper.get('[data-testid="chat-keep"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="chat-keep-page"]').trigger('click')
    await flushPromises()

    expect(mockedSavePage).toHaveBeenCalledWith(
      'what is in Shelby?',
      expect.objectContaining({ answer: 'Three parcels [1].', sources: [CITATION] }),
      // Defaulted from the question, which is almost always the right name.
      'what is in Shelby?',
    )
    expect(wrapper.get('[data-testid="chat-made-link"]').attributes('href')).toBe('/wiki/what-is-in-shelby')
  })

  it('takes a title the reader types instead', async () => {
    mockedList.mockResolvedValue([THREAD])
    mockedSavePage.mockResolvedValue({ slug: 'starter-pack', title: 'Starter pack' })
    streams([{ type: 'text', text: 'Ten resources.' }])
    const wrapper = await mountView()
    await type(wrapper, 'pull a starter pack together')
    await wrapper.get('[data-testid="chat-keep"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="chat-keep-title"]').setValue('Starter pack')
    await wrapper.get('[data-testid="chat-keep-page"]').trigger('click')
    await flushPromises()
    expect(mockedSavePage).toHaveBeenCalledWith(expect.any(String), expect.any(Object), 'Starter pack')
  })

  it('says so when the page cannot be made', async () => {
    mockedList.mockResolvedValue([THREAD])
    mockedSavePage.mockRejectedValue(new Error('library unavailable'))
    streams([{ type: 'text', text: 'Three parcels.' }])
    const wrapper = await mountView()
    await type(wrapper, 'what is in Shelby?')
    await wrapper.get('[data-testid="chat-keep"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="chat-keep-page"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="chat-page-error"]').text()).toContain('library unavailable')
  })
})

/**
 * P14-1 — a client call is a line in the transcript, not a silent effect.
 *
 * `ChatMessageItem` filtered its lines on `kind === 'read'`, so a dispatched
 * map tool would have moved the reader's map and left the conversation
 * saying nothing about why.
 */
describe('ChatView — a client call is visible (P14-1)', () => {
  it('renders a dispatched tool as a line, like a read', async () => {
    stubViewportWidth(1280)
    mockedList.mockResolvedValue([THREAD])
    streams([
      {
        type: 'tool_call',
        phase: 'finished',
        call: {
          id: 'm9',
          tool: 'show_layer',
          kind: 'client',
          status: 'done',
          summary: 'Showed Percent Black on the map',
          args: { layerId: 'pct_Black', on: true },
        },
      },
      { type: 'text', text: 'There it is.' },
    ])
    const wrapper = await mountView()
    await type(wrapper, 'show me percent Black')
    await flushPromises()

    const lines = wrapper.findAll('[data-testid="chat-tool-summary"]').map(n => n.text())
    expect(lines.some(line => line.includes('Showed Percent Black on the map'))).toBe(true)
    wrapper.unmount()
  })
})

/**
 * P14-3 — the page says what it is showing.
 *
 * Until now the whole message body was `{ text, workingSet? }`, so the
 * assistant had a map pane beside it, the power to draw on it since P14-2,
 * and no idea what was already there.
 */
describe('ChatView — what the reader is looking at (P14-3)', () => {
  it('sends nothing about a pane that is shut', async () => {
    stubViewportWidth(1280)
    mockedList.mockResolvedValue([THREAD])
    streams([{ type: 'text', text: 'ok' } as ChatEvent])
    const wrapper = await mountView()
    await type(wrapper, 'what is here?')
    await flushPromises()

    expect(mockedSend.mock.calls[0][6]).toBeNull()
    wrapper.unmount()
  })

  it('sends the layers on the open pane, as ids', async () => {
    stubViewportWidth(1280)
    mockedList.mockResolvedValue([THREAD])
    streams([{ type: 'text', text: 'ok' } as ChatEvent])
    const wrapper = await mountView()
    await wrapper.get('[data-testid="chat-pane-open"]').trigger('click')
    await settleMap()

    streams([{ type: 'text', text: 'ok' } as ChatEvent])
    await type(wrapper, 'what am I looking at?')
    await flushPromises()

    const pane = mockedSend.mock.calls.at(-1)![6] as any
    expect(pane).not.toBeNull()
    // The pane opens on the default livability layer.
    expect(pane.layers.map((l: any) => l.id)).toContain('combined_scores_v2')
    // Ids and codes only — the server supplies every name.
    expect(JSON.stringify(pane)).not.toMatch(/[A-Z][a-z]+ [A-Z][a-z]+/)
    wrapper.unmount()
  })
})

/**
 * P14-7 — a saved view belongs in the pane, not in a new page.
 *
 * `openTargetFor` matched four route shapes and every one of them navigated
 * AWAY from the conversation, which is a strange thing to offer beside a map
 * pane built to show exactly this.
 */
describe('ChatView — showing a saved view in the pane (P14-7)', () => {
  const ANSWER = {
    type: 'text',
    text: 'Saved it: [the view](/views/memphis-2024).',
  } as ChatEvent

  it('offers both, and draws it here without navigating', async () => {
    stubViewportWidth(1280)
    mockedList.mockResolvedValue([THREAD])
    mockedFetchView.mockResolvedValue({
      slug: 'memphis-2024',
      title: 'Memphis 2024',
      type: 'map',
      state: { layers: [{ layerId: 'pct_Black', weight: 5 }], filters: [], limit: null, regionStates: [] },
      results: [],
    } as never)
    streams([ANSWER])
    const wrapper = await mountView()
    await type(wrapper, 'save the memphis view')
    await flushPromises()

    expect(wrapper.find('[data-testid="chat-open"]').exists()).toBe(true)
    await wrapper.get('[data-testid="chat-show-here"]').trigger('click')
    await settleMap()

    expect(wrapper.find('[data-testid="chat-pane"]').exists()).toBe(true)
    expect(mockedFetchView).toHaveBeenCalledWith('memphis-2024')
    wrapper.unmount()
  })

  it('offers only Open on a phone, where there is no pane', async () => {
    stubViewportWidth(600)
    mockedList.mockResolvedValue([THREAD])
    streams([ANSWER])
    const wrapper = await mountView()
    await type(wrapper, 'save the memphis view')
    await flushPromises()

    expect(wrapper.find('[data-testid="chat-open"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="chat-show-here"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('says so when the view cannot be drawn', async () => {
    stubViewportWidth(1280)
    mockedList.mockResolvedValue([THREAD])
    // A table view has no map in it, and `mapStateOf` says so.
    mockedFetchView.mockResolvedValue({
      slug: 'memphis-2024', title: 'x', type: 'table', state: {}, results: [],
    } as never)
    streams([ANSWER])
    const wrapper = await mountView()
    await type(wrapper, 'save the memphis view')
    await flushPromises()
    await wrapper.get('[data-testid="chat-show-here"]').trigger('click')
    await flushPromises()

    expect(wrapper.get('[data-testid="chat-show-error"]').text()).toContain('no map in it')
    wrapper.unmount()
  })
})

/**
 * P16-26 — the reader sees a reference.
 *
 * End to end, on the page: a link the answer carries into the app renders
 * with its kind mark and its path on hover, and a loaded thread's citation
 * reads the same way. The form, the restore pass and the per-kind marks are
 * tested where they live (`reference.test.ts`, `renderMarkdown.spec.ts`);
 * what this adds is that the page actually renders them.
 */
describe('ChatView — references in the thread (P16-26)', () => {
  it('renders an in-app link in a streamed answer as a reference', async () => {
    streams([{ type: 'text', text: 'It is in the [Water sources brief](/wiki/water-sources-brief).' }])
    const wrapper = await mountView()
    await type(wrapper, 'where are the water sources written up?')

    const answer = wrapper.get('[data-testid="chat-answer"]')
    expect(answer.html()).toContain('class="ref ref-page"')
    expect(answer.html()).toContain('title="page · /wiki/water-sources-brief"')
    expect(answer.text()).toContain('Water sources brief')
  })

  it('renders a loaded thread’s citation as the same reference', async () => {
    mockedList.mockResolvedValue([THREAD])
    mockedGet.mockResolvedValue({
      chat: THREAD,
      messages: [
        { id: 1, role: 'user', text: 'how many parcels?', toolCalls: [], citations: [], createdAt: '2026-09-20T10:00:00Z' },
        {
          id: 2,
          role: 'assistant',
          text: 'Three [1].',
          toolCalls: [],
          citations: [CITATION],
          createdAt: '2026-09-20T10:00:01Z',
        },
      ] as ChatMessage[],
    })
    const wrapper = await mountView()
    await flushPromises()

    const title = wrapper.get('[data-testid="chat-citation"] .citation-title')
    expect(title.attributes('class')).toContain('ref-dataset')
    expect(title.attributes('title')).toBe('dataset · /library/parcels')
  })
})

/**
 * MW-1. The second reference host. The chat page's pane is the same pane, so
 * the only thing worth re-proving here is the part that is this page's own:
 * its URL. `?map=full` lives beside `?set=`, and expanding must not disturb
 * the scope or the thread the conversation is in.
 */
describe('ChatView — expanding the pane (MW-1)', () => {
  it('expands, writes ?map=full, and minimizes back', async () => {
    stubViewportWidth(1280)
    const wrapper = await mountView()
    await openPane(wrapper)
    expect(wrapper.find('[data-testid="chat-pane"]').classes()).not.toContain('map-pane--expanded')

    await wrapper.get('[data-testid="chat-pane-expand"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="chat-pane"]').classes()).toContain('map-pane--expanded')
    expect(router.currentRoute.value.query.map).toBe('full')

    await wrapper.get('[data-testid="chat-pane-minimize"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="chat-pane"]').classes()).not.toContain('map-pane--expanded')
    expect(router.currentRoute.value.query.map).toBeUndefined()
    wrapper.unmount()
  })

  it('comes back expanded from a reload of ?map=full', async () => {
    stubViewportWidth(1280)
    const wrapper = await mountView('/chat?map=full')
    await settleMap()
    // Nothing was pressed: a conversation whose map filled the page comes
    // back to it, which is the point of putting the state in the URL.
    expect(wrapper.get('[data-testid="chat-pane"]').classes()).toContain('map-pane--expanded')
    wrapper.unmount()
  })

  it('leaves the scope it is conversing in alone', async () => {
    stubViewportWidth(1280)
    mockedWorkingSet.mockResolvedValue({ slug: 'memphis', name: 'Memphis' } as unknown as Awaited<ReturnType<typeof fetchWorkingSet>>)
    const wrapper = await mountView('/chat?set=memphis')
    await openPane(wrapper)

    await wrapper.get('[data-testid="chat-pane-expand"]').trigger('click')
    await flushPromises()

    expect(router.currentRoute.value.query.set).toBe('memphis')
    expect(router.currentRoute.value.query.map).toBe('full')
    wrapper.unmount()
  })

  it('ignores ?map=full on a phone, where there is no pane at all', async () => {
    stubViewportWidth(390)
    const wrapper = await mountView('/chat?map=full')
    await flushPromises()
    expect(wrapper.find('[data-testid="chat-pane"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('resizes the map it has rather than mounting a second one', async () => {
    stubViewportWidth(1280)
    const wrapper = await mountView()
    await openPane(wrapper)
    const map = lastStubMap()
    const resizes = map.resizes

    await wrapper.get('[data-testid="chat-pane-expand"]').trigger('click')
    await flushPromises()

    expect(map.resizes).toBe(resizes + 1)
    expect(StubMap.instances).toHaveLength(1)
    expect(map.removed).toBe(false)
    wrapper.unmount()
  })
})

/**
 * MW-4. The pane's Lens, in the host that has the most reason for it: the
 * assistant draws a layer, and the reader needs to know what they are looking
 * at — and to be able to answer the next question themselves.
 */
describe('ChatView — the pane names what it is showing (MW-4)', () => {
  it('puts the Lens over the canvas, bottom-left', async () => {
    stubViewportWidth(1280)
    const wrapper = await mountView()
    await openPane(wrapper)
    expect(wrapper.find('[data-testid="pane-overlay"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="pane-lens"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('names the layer the assistant drew', async () => {
    stubViewportWidth(1280)
    mockedList.mockResolvedValue([THREAD])
    streams([
      {
        type: 'tool_call',
        phase: 'started',
        call: {
          id: 'm1',
          tool: 'show_layer',
          kind: 'client',
          status: 'running',
          summary: 'Showed Percent Black on the map',
          args: { layerId: 'pct_Black', on: true },
        },
      },
      { type: 'text', text: 'Shelby is in the top decile.' },
    ])
    const wrapper = await mountView()
    await type(wrapper, 'show me percent Black')
    await settleMap()

    // What the assistant drew, named — rather than the index it replaced.
    // DW-5: the headline is the public map's own `LensHeader` now, so the
    // line carries its eyebrow ("ACTIVE QUERY", a scored layer being a query)
    // around the name.
    expect(wrapper.get('[data-testid="pane-lens-headline"]').text()).toContain('Percent Black')
    wrapper.unmount()
  })
})

/**
 * DP-A9: the first load says what it is doing.
 *
 * `onMounted` runs after the first paint, so on frame one `threadsLoading`
 * was still false and the thread list still empty — and the conversation
 * column rendered "Ask in plain words — …", the copy for *you have no
 * chats*, to a reader with twenty of them waiting on a cold API. Ten seconds
 * of it on the live walkthrough, read as a blank page.
 */
describe('ChatView — the first load (DP-A9)', () => {
  /** The threads request, held open, so the first frame can be inspected. */
  function hangingThreads(): () => void {
    let release!: () => void
    mockedList.mockImplementation(
      () => new Promise(resolve => { release = () => resolve([THREAD]) }),
    )
    return () => release()
  }

  it('shows the shell and "Loading your chats…" from the very first frame', async () => {
    const release = hangingThreads()
    router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/chat', component: ChatView },
        { path: '/:pathMatch(.*)*', component: { template: '<div />' } },
      ],
    })
    await router.push('/chat')
    await router.isReady()
    const wrapper = mount(ChatView, { global: { plugins: [router] } })

    // Not one tick later: the page shell, and a state that is true.
    expect(wrapper.find('[data-testid="chat-conversation"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="chat-booting"]').text()).toBe('Loading your chats…')
    // And never the "you have no chats" invitation while we do not know.
    expect(wrapper.find('[data-testid="chat-empty"]').exists()).toBe(false)
    // The thread column says the same thing rather than looking empty.
    expect(wrapper.find('[data-testid="chat-threads-loading"]').exists()).toBe(true)

    release()
    await flushPromises()
    expect(wrapper.find('[data-testid="chat-booting"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('does not flicker between loading the list and opening the newest thread', async () => {
    mockedList.mockResolvedValue([THREAD])
    let openChat!: () => void
    mockedGet.mockImplementation(
      () => new Promise(resolve => { openChat = () => resolve({ chat: THREAD, messages: [] }) }),
    )
    const wrapper = await mountView()
    // Still the one state, not "Opening the conversation…" over an empty page.
    expect(wrapper.get('[data-testid="chat-booting"]').text()).toBe('Loading your chats…')
    expect(wrapper.find('[data-testid="chat-loading"]').exists()).toBe(false)
    // The threads themselves are already drawn, though — the column stops
    // saying "loading" the moment it has something of its own to show.
    expect(wrapper.find('[data-testid="chat-threads-loading"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('Shelby follow-up')
    openChat()
    await flushPromises()
    expect(wrapper.find('[data-testid="chat-booting"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('reaches the honest empty state when there really are no chats', async () => {
    mockedList.mockResolvedValue([])
    const wrapper = await mountView()
    expect(wrapper.find('[data-testid="chat-booting"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="chat-empty"]').text()).toContain('Ask in plain words')
    wrapper.unmount()
  })

  it('settles even when the threads request fails — a spinner that never stops is worse', async () => {
    mockedList.mockRejectedValue(new Error('the library is down'))
    const wrapper = await mountView()
    expect(wrapper.find('[data-testid="chat-booting"]').exists()).toBe(false)
    // The thread column owns saying what went wrong.
    expect(wrapper.find('[data-testid="chat-threads-error"]').exists()).toBe(true)
    wrapper.unmount()
  })
})
