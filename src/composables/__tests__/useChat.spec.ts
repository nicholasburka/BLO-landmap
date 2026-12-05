import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest'

vi.mock('@/lib/apiBase', () => ({
  internalFetch: vi.fn(),
  setInternalCsrfToken: vi.fn(),
  API_URL: 'http://api.test',
}))

vi.mock('@/composables/useAuth', () => ({
  useAuth: () => ({
    getToken: () => 'session-token',
    clearAuth: vi.fn(),
    ensureSession: vi.fn(),
  }),
  registerLogoutHook: vi.fn(),
}))

import { useChat } from '../useChat'
import type { ToolContext } from '@/lib/mapTools'
import type { PaneContext } from '@/lib/libraryChat'

/**
 * MW-6's body shape, and nothing else in this composable.
 *
 * The public map's Ask bar sent `context: { activeFilters }` and no more, so
 * "what am I looking at?" was unanswerable at the one surface where a reader
 * is looking at something. This is the assertion that the current view
 * actually leaves the browser — the rest of the chat loop is covered by the
 * Map specs that drive it.
 */

const TOOL_CTX = {
  get map() {
    return null
  },
  applyQueryState: vi.fn(),
  openCountyModal: vi.fn(),
  toggleRankingPanel: vi.fn(),
  triggerHousingSearch: vi.fn(),
  zoomToGeoId: vi.fn(),
  showLayer: vi.fn(async () => null),
  getTopRankedCounties: vi.fn(async () => []),
} as unknown as ToolContext

const VIEW: PaneContext = {
  layers: [{ id: 'internal-data-centers' }],
  filters: [],
  states: [],
  limit: null,
  county: { geoId: '47157' },
  entity: { layerId: 'internal-data-centers', label: 'Memphis Depot' },
  viewport: { center: [-90.049, 35.1495], zoom: 11 },
}

/** One plain answer, so `sendMessage` makes exactly one request. */
function answered() {
  return {
    ok: true,
    status: 200,
    json: async () => ({
      message: { content: [{ type: 'text', text: 'Nine of them.' }], stop_reason: 'end_turn' },
      stopReason: 'end_turn',
    }),
  } as unknown as Response
}

let fetchMock: Mock<any[], any>

/** The JSON body of the one request that went out. */
function sentBody(): Record<string, any> {
  const [, init] = fetchMock.mock.calls[0] as [string, RequestInit]
  return JSON.parse(String(init.body))
}

beforeEach(() => {
  localStorage.clear()
  fetchMock = vi.fn(async () => answered())
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
  localStorage.clear()
})

describe('useChat — the current view on the wire (MW-6)', () => {
  it('sends the view the host handed it under context.view', async () => {
    const chat = useChat(TOOL_CTX, { getView: () => VIEW })
    await chat.sendMessage('how many are in Shelby County?')

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(sentBody().context.view).toEqual(VIEW)
  })

  it('keeps the active filters beside it — MW-6 adds a field, it does not replace one', async () => {
    const filters = [{ layerId: 'pct_Black', operator: 'greater_than' as const, value: 20 }]
    const chat = useChat(TOOL_CTX, {
      getActiveFilters: () => filters,
      getView: () => VIEW,
    })
    await chat.sendMessage('and the wages?')

    expect(sentBody().context).toEqual({ activeFilters: filters, view: VIEW })
  })

  it('sends no view field at all when the map has nothing to say', async () => {
    const chat = useChat(TOOL_CTX, { getView: () => null })
    await chat.sendMessage('what is this site?')

    expect(sentBody().context).toEqual({ activeFilters: [] })
    expect(sentBody().context).not.toHaveProperty('view')
  })

  it('is unchanged for a host that passes no getView', async () => {
    const chat = useChat(TOOL_CTX, {})
    await chat.sendMessage('top 5 affordable counties')

    expect(sentBody().context).toEqual({ activeFilters: [] })
  })

  it('reads the view per request, so a turn that redraws the map describes what it drew', async () => {
    // A tool loop changes the map between round trips. Two requests, two
    // reads — the second must not repeat the first one's screen.
    const screens: (PaneContext | null)[] = [
      null,
      { ...VIEW, layers: [{ id: 'internal-data-centers' }] },
    ]
    let call = 0
    fetchMock.mockImplementation(async () => {
      if (call++ === 0) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            message: {
              content: [{ type: 'tool_use', id: 'tu_1', name: 'show_layer', input: { layerId: 'x' } }],
              stop_reason: 'tool_use',
            },
            stopReason: 'tool_use',
          }),
        } as unknown as Response
      }
      return answered()
    })

    const chat = useChat(TOOL_CTX, { getView: () => screens[Math.min(call, 1)] })
    await chat.sendMessage('show me the data centers')

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(sentBody().context).not.toHaveProperty('view')
    const second = JSON.parse(String((fetchMock.mock.calls[1] as [string, RequestInit])[1].body))
    expect(second.context.view).toEqual(screens[1])
  })
})
