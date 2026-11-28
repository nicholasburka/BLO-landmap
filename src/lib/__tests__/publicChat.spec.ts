import { describe, it, expect, beforeEach, vi } from 'vitest'
import type { PublicChatBlock, PublicChatMessage } from '@/lib/publicChat'
import type { ToolContext } from '@/lib/mapTools'

/**
 * P16-3 — the public map's wire contract, named rather than borrowed.
 *
 * Nothing about the BLOCK SHAPE changed, so a thread a browser already
 * saved to `localStorage` under `blo:conversation` (useChat.ts:94-97) has to
 * keep loading. This file builds a captured v1 thread from the exact shapes
 * `useChat.ts` persists (`:379-396`'s `PersistedConversation`) — a user
 * turn, an assistant turn carrying a `tool_use` block, and a user turn of
 * `tool_result` blocks — and checks two things: that those shapes satisfy
 * `PublicChatMessage`/`PublicChatBlock`, and that `useChat`'s own restore
 * path (`hydrate`, via `useChat()`) accepts the payload and still rewinds.
 *
 * `useChat.ts` transitively imports `useAuth.ts`, which fires an anonymous
 * `POST /api/session` at module load — harmless in the app, but a real
 * `fetch` call in a test. `fetch` is stubbed before the dynamic import below
 * so hydrating a thread here never touches the network.
 */

vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ token: 'test-token' }), { status: 200 })))

const { useChat } = await import('@/composables/useChat')
const STORAGE_KEY = 'blo:conversation'

function fakeToolContext(): ToolContext {
  return {
    map: null,
    applyQueryState: vi.fn(),
    openCountyModal: vi.fn(),
    toggleRankingPanel: vi.fn(),
    triggerHousingSearch: vi.fn(),
    zoomToGeoId: vi.fn(),
    getTopRankedCounties: vi.fn(async () => []),
  }
}

describe('a captured v1 blo:conversation thread satisfies the public chat block types', () => {
  it('types a plain user turn, an assistant tool_use block, and a user tool_result block', () => {
    // Explicit `PublicChatBlock`/`PublicChatMessage` annotations below are
    // the actual check: `npm run type-check` fails this file if any of
    // these three shapes — which is all `routes/chat.ts`'s whitelist
    // validator and `useChat.ts` ever produce or accept — drifts from what
    // the contract in src/lib/publicChat.ts declares.
    const userTurn: PublicChatMessage = { role: 'user', content: 'top 5 affordable counties in Tennessee' }

    const toolUseBlocks: PublicChatBlock[] = [
      { type: 'text', text: "I'll look that up for you." },
      {
        type: 'tool_use',
        id: 't1',
        name: 'set_query_state',
        input: { layers: [{ layerId: 'median_home_value', weight: 8, direction: 'lower_better' }], filters: [], limit: 5, regionStates: ['TN'] },
      },
    ]
    const assistantTurn: PublicChatMessage = { role: 'assistant', content: toolUseBlocks }

    const toolResultBlocks: PublicChatBlock[] = [
      { type: 'tool_result', tool_use_id: 't1', content: 'Applied query state. Top 5: Hancock, Lake, Clay, Pickett, Grundy.' },
    ]
    const toolResultTurn: PublicChatMessage = { role: 'user', content: toolResultBlocks }

    expect(userTurn.content).toBe('top 5 affordable counties in Tennessee')
    expect(Array.isArray(assistantTurn.content) && assistantTurn.content[1]).toEqual({
      type: 'tool_use',
      id: 't1',
      name: 'set_query_state',
      input: { layers: [{ layerId: 'median_home_value', weight: 8, direction: 'lower_better' }], filters: [], limit: 5, regionStates: ['TN'] },
    })
    expect(Array.isArray(toolResultTurn.content) && toolResultTurn.content[0].type).toBe('tool_result')
  })
})

describe("useChat's restore path accepts a captured v1 thread", () => {
  beforeEach(() => localStorage.clear())

  /** Two full turns, in the exact shape `persist()` writes
   *  (useChat.ts:379-396): the first a plain text exchange, the second the
   *  three block kinds this ticket names — a user turn, an assistant turn
   *  with a `tool_use` block, and a user turn of a `tool_result` block.
   *  `activeTurnIndex` and each turn's `snapshot` are exactly where
   *  `captureSnapshotForLastUserTurn`/`lastUserMessageIndex` put them: on
   *  the LAST role:'user' message of each turn, which for a turn with tool
   *  calls is the `tool_result` message, not the question that started it. */
  function capturedThread() {
    const earlierSnapshot = {
      layers: [],
      filters: [],
      limit: null,
      regionStates: [],
      currentCountyId: null,
      currentCountyName: null,
      listingsCount: 0,
    }
    const laterSnapshot = {
      layers: [{ layerId: 'median_home_value', weight: 8, direction: 'lower_better' as const }],
      filters: [],
      limit: 5,
      regionStates: ['TN'],
      currentCountyId: null,
      currentCountyName: null,
      listingsCount: 5,
    }
    return {
      v: 1,
      savedAt: Date.now(),
      activeTurnIndex: 4,
      messages: [
        { role: 'user', content: 'what can this do?', displayText: 'what can this do?', snapshot: earlierSnapshot },
        {
          role: 'assistant',
          content: [{ type: 'text', text: 'I can rank counties by any factor you care about.' }],
          displayText: 'I can rank counties by any factor you care about.',
        },
        {
          role: 'user',
          content: 'top 5 affordable counties in Tennessee',
          displayText: 'top 5 affordable counties in Tennessee',
        },
        {
          role: 'assistant',
          content: [
            { type: 'text', text: "I'll look that up for you." },
            {
              type: 'tool_use',
              id: 't1',
              name: 'set_query_state',
              input: { layers: [{ layerId: 'median_home_value', weight: 8, direction: 'lower_better' }], filters: [], limit: 5, regionStates: ['TN'] },
            },
          ],
          displayText: "I'll look that up for you.",
          toolCalls: [
            {
              name: 'set_query_state',
              input: { layers: [{ layerId: 'median_home_value', weight: 8, direction: 'lower_better' }], filters: [], limit: 5, regionStates: ['TN'] },
              result: 'Applied query state. Top 5: Hancock, Lake, Clay, Pickett, Grundy.',
            },
          ],
        },
        {
          role: 'user',
          content: [
            { type: 'tool_result', tool_use_id: 't1', content: 'Applied query state. Top 5: Hancock, Lake, Clay, Pickett, Grundy.' },
          ],
          snapshot: laterSnapshot,
        },
        {
          role: 'assistant',
          content: [{ type: 'text', text: 'Here are the top 5 most affordable counties in Tennessee: Hancock, Lake, Clay, Pickett, and Grundy.' }],
          displayText: 'Here are the top 5 most affordable counties in Tennessee: Hancock, Lake, Clay, Pickett, and Grundy.',
        },
      ],
    }
  }

  it('restores every message, byte-identical, and replays the latest turn’s snapshot', () => {
    const persisted = capturedThread()
    localStorage.setItem(STORAGE_KEY, JSON.stringify(persisted))

    const applySnapshot = vi.fn()
    const { messages, activeTurnIndex } = useChat(fakeToolContext(), { applySnapshot })

    expect(messages.value).toEqual(persisted.messages)
    expect(activeTurnIndex.value).toBe(4)
    expect(applySnapshot).toHaveBeenCalledTimes(1)
    expect(applySnapshot).toHaveBeenCalledWith(persisted.messages[4].snapshot)
  })

  it('still rewinds to an earlier turn after restoring', () => {
    const persisted = capturedThread()
    localStorage.setItem(STORAGE_KEY, JSON.stringify(persisted))

    const applySnapshot = vi.fn()
    const { activeTurnIndex, rewindToTurn } = useChat(fakeToolContext(), { applySnapshot })
    applySnapshot.mockClear() // only the rewind call below is under test

    rewindToTurn(0)

    expect(activeTurnIndex.value).toBe(0)
    expect(applySnapshot).toHaveBeenCalledTimes(1)
    expect(applySnapshot).toHaveBeenCalledWith(persisted.messages[0].snapshot)
  })

  it('ignores a conversation too old to restore (the 7-day TTL) and a schema mismatch', () => {
    const persisted = capturedThread()
    const eightDays = 8 * 24 * 60 * 60 * 1000
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...persisted, savedAt: Date.now() - eightDays }))
    const { messages: tooOld } = useChat(fakeToolContext())
    expect(tooOld.value).toEqual([])

    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...persisted, v: 0 }))
    const { messages: wrongVersion } = useChat(fakeToolContext())
    expect(wrongVersion.value).toEqual([])
  })
})
