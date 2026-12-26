import { describe, it, expect, vi, beforeEach } from 'vitest'
import { nextTick } from 'vue'
import { flushPromises } from '@vue/test-utils'

vi.mock('@/composables/useAuth', () => ({
  useAuth: () => ({ internalUser: { value: { username: 'dev', role: 'admin' } } }),
  registerLogoutHook: vi.fn(),
}))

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
    // The real implementation is its own spec (`lib/__tests__/libraryChat.spec.ts`
    // — interval/deadline/abort). Mocked here so a turn's reaction to what it
    // resolves with can be tested without driving its timing at all.
    pollForAnswer: vi.fn(),
  }
})

import {
  listChats,
  createChat,
  getChat,
  renameChat,
  archiveChat,
  confirmAction,
  sendMessage,
  pollForAnswer,
  ChatStreamError,
  StreamCutError,
  STREAM_RECOVERING_TEXT,
  STREAM_RECOVERY_FAILED_TEXT,
  type Chat,
  type ChatDoneEvent,
  type ChatEvent,
  type ChatMessage,
  type ChatToolCall,
  type RecoveredTurn,
} from '@/lib/libraryChat'
import { AskRequestError, clearRecentQuestions, recentQuestions, rememberQuestion } from '@/lib/ask'
import { useLibraryChat, actionStateOf } from '../useLibraryChat'

const mockedList = vi.mocked(listChats)
const mockedCreate = vi.mocked(createChat)
const mockedGet = vi.mocked(getChat)
const mockedRename = vi.mocked(renameChat)
const mockedArchive = vi.mocked(archiveChat)
const mockedConfirm = vi.mocked(confirmAction)
const mockedSend = vi.mocked(sendMessage)
const mockedPoll = vi.mocked(pollForAnswer)

const THREAD: Chat = { id: 1, title: 'Shelby follow-up', createdAt: '2026-09-20T10:00:00Z', updatedAt: '2026-09-20T10:00:00Z' }
const OTHER: Chat = { id: 2, title: 'Flood risk', createdAt: '2026-09-19T10:00:00Z', updatedAt: '2026-09-19T10:00:00Z' }

const PROPOSAL: ChatToolCall = {
  id: 'a1',
  tool: 'create_note',
  kind: 'write',
  status: 'proposed',
  summary: 'Write a note “Shelby follow-up”',
  args: { title: 'Shelby follow-up', body: 'Three parcels.' },
}

/** `sendMessage` as the page sees it: a scripted list of events, then done. */
function streams(events: ChatEvent[], done: ChatDoneEvent = { type: 'done', chatId: 1, messageId: 9, userMessageId: 8 }) {
  mockedSend.mockImplementation(async (_chatId, _text, onEvent) => {
    for (const event of events) onEvent(event)
    return done
  })
}

/** An open thread with nothing said in it yet. */
async function openThread(chat = THREAD, messages: ChatMessage[] = []) {
  mockedList.mockResolvedValue([chat])
  mockedGet.mockResolvedValue({ chat, messages })
  const chat$ = useLibraryChat()
  await chat$.loadThreads()
  await chat$.openThread(chat.id)
  return chat$
}

beforeEach(() => {
  for (const mock of [mockedList, mockedCreate, mockedGet, mockedRename, mockedArchive, mockedConfirm, mockedSend, mockedPoll]) mock.mockReset()
  mockedList.mockResolvedValue([])
})

describe('threads', () => {
  it('lists threads and opens one with its stored messages', async () => {
    const stored: ChatMessage[] = [
      { id: 1, role: 'user', text: 'what is in Shelby?', toolCalls: [], citations: [], createdAt: 'a' },
      { id: 2, role: 'assistant', text: 'Three parcels [1].', toolCalls: [], citations: [], createdAt: 'b' },
    ]
    const chat$ = await openThread(THREAD, stored)
    expect(chat$.threads.value).toEqual([THREAD])
    expect(chat$.currentChat.value).toEqual(THREAD)
    expect(chat$.messages.value).toHaveLength(2)
    expect(chat$.messagesLoading.value).toBe(false)
  })

  /**
   * P16-13 — a thread loaded from the server carries the same provenance a
   * live turn does. The composable needs no plumbing for this: `served` is
   * now a field of `ChatMessage` itself (`src/lib/libraryChat.ts`), so
   * whatever `getChat` hands back rides straight onto `messages.value`.
   */
  it('keeps a loaded message’s provenance, not only a live turn’s', async () => {
    const served = {
      model: 'tinfoil/deepseek-v4-1-flash',
      provider: 'coop',
      servedModel: 'tinfoil/deepseek-v4-1-flash',
      servedProvider: 'coop',
      fellBack: false,
    }
    const stored: ChatMessage[] = [
      { id: 1, role: 'user', text: 'how many organizations are in Georgia?', toolCalls: [], citations: [], createdAt: 'a' },
      { id: 2, role: 'assistant', text: 'Two organizations [1].', toolCalls: [], citations: [], createdAt: 'b', served },
    ]
    const chat$ = await openThread(THREAD, stored)
    expect(chat$.messages.value[1].served).toEqual(served)
  })

  it('starts a new thread and puts it at the top of the list', async () => {
    mockedList.mockResolvedValue([OTHER])
    mockedCreate.mockResolvedValue(THREAD)
    const chat$ = useLibraryChat()
    await chat$.loadThreads()
    await chat$.startThread()
    expect(mockedCreate).toHaveBeenCalledWith()
    expect(chat$.threads.value.map(t => t.id)).toEqual([1, 2])
    expect(chat$.currentChatId.value).toBe(1)
    expect(chat$.messages.value).toEqual([])
  })

  it('renames a thread in place', async () => {
    const chat$ = await openThread()
    mockedRename.mockResolvedValue({ ...THREAD, title: 'Shelby parcels' })
    await chat$.rename(1, '  Shelby parcels  ')
    expect(mockedRename).toHaveBeenCalledWith(1, 'Shelby parcels')
    expect(chat$.threads.value[0].title).toBe('Shelby parcels')
  })

  it('will not rename to nothing', async () => {
    const chat$ = await openThread()
    await chat$.rename(1, '   ')
    expect(mockedRename).not.toHaveBeenCalled()
  })

  it('archives a thread and closes it when it was the open one', async () => {
    const chat$ = await openThread()
    mockedArchive.mockResolvedValue(undefined)
    await chat$.archive(1)
    expect(chat$.threads.value).toEqual([])
    expect(chat$.currentChatId.value).toBeNull()
    expect(chat$.messages.value).toEqual([])
  })

  it('says something a person can read when the library is down', async () => {
    mockedList.mockRejectedValue(new AskRequestError(503, 'The library is not available right now. Please try again in a minute.'))
    const chat$ = useLibraryChat()
    await chat$.loadThreads()
    expect(chat$.threadsError.value).toContain('not available right now')
  })
})

describe('a turn', () => {
  it('shows the question at once and assembles the answer from text deltas', async () => {
    const chat$ = await openThread()
    streams([
      { type: 'text', text: 'Three parcels are in Shelby [1].' },
      { type: 'text', text: 'Two are wooded.' },
      {
        type: 'citations',
        citations: [{ n: 1, slug: 'parcels', kind: 'dataset', title: 'Parcels', href: '/library/parcels', snippet: 'One row per parcel.', cited: true }],
      },
    ])
    await chat$.send('  what is in Shelby?  ')

    // P11-9's fifth argument: the working set the turn is scoped to, '' for none.
    expect(mockedSend).toHaveBeenCalledWith(
      1,
      'what is in Shelby?',
      expect.any(Function),
      expect.any(Object),
      '',
      // P14-2/P14-3: no hooks here, so this page has no pane and sends
      // nothing about one.
      false,
      null,
    )
    const [question, answer] = chat$.messages.value
    expect(question).toMatchObject({ id: 8, role: 'user', text: 'what is in Shelby?' })
    // Joined with a blank line, exactly as the server stores it.
    expect(answer.text).toBe('Three parcels are in Shelby [1].\n\nTwo are wooded.')
    expect(answer).toMatchObject({ id: 9, role: 'assistant', pending: false })
    expect(answer.citations).toHaveLength(1)
    expect(chat$.streaming.value).toBe(false)
  })

  it('keeps a question whose answer cited something, for "Insert citation" to offer', async () => {
    clearRecentQuestions()
    const cite = (cited: boolean): ChatEvent => ({
      type: 'citations',
      citations: [{ n: 1, slug: 'parcels', kind: 'dataset', title: 'Parcels', href: '/library/parcels', snippet: '', cited }],
    })
    const chat$ = await openThread()
    streams([{ type: 'text', text: 'Nothing on that.' }, cite(false)])
    await chat$.send('what is on Mars?')
    expect(recentQuestions()).toEqual([])

    streams([{ type: 'text', text: 'Three [1].' }, cite(true)])
    await chat$.send('what is in Shelby?')
    expect(recentQuestions().map(item => item.q)).toEqual(['what is in Shelby?'])

    // One an Ask box already kept, with its dataset, is not kept twice.
    clearRecentQuestions()
    rememberQuestion('what is in Shelby?', 'parcels')
    streams([{ type: 'text', text: 'Three [1].' }, cite(true)])
    await chat$.send('what is in Shelby?')
    expect(recentQuestions()).toMatchObject([{ q: 'what is in Shelby?', dataset: 'parcels' }])
    clearRecentQuestions()
  })

  it('renders the live text while the answer is still streaming', async () => {
    const chat$ = await openThread()
    let emit!: (event: ChatEvent) => void
    let finish!: () => void
    mockedSend.mockImplementation(
      (_chatId, _text, onEvent) =>
        new Promise(resolve => {
          emit = onEvent
          finish = () => resolve({ type: 'done', chatId: 1, messageId: 9, userMessageId: 8 })
        }),
    )
    const turn = chat$.send('what is in Shelby?')
    await nextTick()
    expect(chat$.streaming.value).toBe(true)
    expect(chat$.messages.value[1]).toMatchObject({ role: 'assistant', text: '', pending: true })

    emit({ type: 'text', text: 'Three parcels' })
    expect(chat$.messages.value[1].text).toBe('Three parcels')
    finish()
    await turn
    expect(chat$.streaming.value).toBe(false)
    expect(chat$.messages.value[1].pending).toBe(false)
  })

  it('turns a tool call from running into its finished one-line summary', async () => {
    const chat$ = await openThread()
    const started: ChatToolCall = { id: 'c1', tool: 'search_library', kind: 'read', status: 'running', summary: 'Searched the library for “Shelby”' }
    streams([
      { type: 'tool_call', phase: 'started', call: started },
      { type: 'tool_call', phase: 'finished', call: { ...started, status: 'done', summary: 'Searched the library for “Shelby” · 6 results' } },
      { type: 'text', text: 'Three parcels.' },
    ])
    await chat$.send('what is in Shelby?')
    const calls = chat$.messages.value[1].toolCalls
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ id: 'c1', status: 'done', summary: 'Searched the library for “Shelby” · 6 results' })
  })

  it('hangs a proposed write on the answer without running anything', async () => {
    const chat$ = await openThread()
    streams([{ type: 'proposed_action', action: PROPOSAL }, { type: 'text', text: 'I can write that note.' }])
    await chat$.send('note that down')
    expect(chat$.messages.value[1].toolCalls[0]).toMatchObject({ status: 'proposed' })
    expect(mockedConfirm).not.toHaveBeenCalled()
  })

  it('creates the thread when there is not one yet, naming it from the message', async () => {
    mockedCreate.mockResolvedValue(THREAD)
    streams([{ type: 'text', text: 'Three parcels.' }])
    const chat$ = useLibraryChat()
    await chat$.send('what is in Shelby?')
    expect(mockedCreate).toHaveBeenCalledWith({ message: 'what is in Shelby?' })
    expect(chat$.currentChatId.value).toBe(1)
    expect(chat$.messages.value).toHaveLength(2)
    // The first turn names an untitled thread server-side, so the list is re-read.
    expect(mockedList).toHaveBeenCalled()
  })

  it('ignores an empty message and a second send while one is streaming', async () => {
    const chat$ = await openThread()
    mockedSend.mockReturnValue(new Promise(() => {}))
    await chat$.send('   ')
    expect(mockedSend).not.toHaveBeenCalled()
    void chat$.send('first')
    await nextTick()
    await chat$.send('second')
    expect(mockedSend).toHaveBeenCalledTimes(1)
  })

  it('keeps the honesty line as the answer and tells an admin why (P5-75)', async () => {
    const chat$ = await openThread()
    const honesty = 'The answering service is unavailable right now. Please try again in a minute.'
    mockedSend.mockImplementation(async (_chatId, _text, onEvent) => {
      onEvent({ type: 'text', text: honesty })
      throw new ChatStreamError(honesty, 'no-key', 12)
    })
    await chat$.send('what is in Shelby?')
    expect(chat$.messages.value).toHaveLength(2)
    expect(chat$.messages.value[1]).toMatchObject({ id: 12, text: honesty, pending: false })
    expect(chat$.error.value).toBe('The answering model is not configured on the server.')
    expect(chat$.streaming.value).toBe(false)
  })

  /**
   * P16-6 — the turn says who answered it.
   *
   * Kept on the message rather than rendered: P16-13 is the line on the page,
   * and it needs this for a thread loaded from the server as well as for the
   * turn in flight.
   */
  it('keeps who answered on the message', async () => {
    const chat$ = await openThread()
    const served = {
      model: 'tinfoil/deepseek-v4-1-flash',
      provider: 'coop',
      servedModel: 'claude-sonnet-5',
      servedProvider: 'anthropic',
      fellBack: true,
    }
    streams([{ type: 'text', text: 'Two organizations [1].' }], {
      type: 'done',
      chatId: 1,
      messageId: 9,
      userMessageId: 8,
      served,
    })
    await chat$.send('how many organizations are in Georgia?')
    expect(chat$.messages.value[1]).toMatchObject({ id: 9, served })
  })

  /**
   * P16-26 follow-up — the reader sees the restored text live, not only on reload.
   *
   * The `text` events applied while the turn streamed are the model's own,
   * unlinked; `done.text` is the final, restored answer, and the composable
   * replaces what it had assembled with it.
   */
  it('replaces the streamed text with the restored answer the done event carries', async () => {
    const chat$ = await openThread()
    streams([{ type: 'text', text: 'The Organizations table lists three of them [1].' }], {
      type: 'done',
      chatId: 1,
      messageId: 9,
      userMessageId: 8,
      text: 'The [Organizations](/library/organizations) table lists three of them [1].',
    })
    await chat$.send('who is in the organizations table?')
    expect(chat$.messages.value[1].text).toBe('The [Organizations](/library/organizations) table lists three of them [1].')
  })

  it('keeps the streamed text when an older server sends a done event with none', async () => {
    const chat$ = await openThread()
    streams([{ type: 'text', text: 'Partition sales are the mechanism most often named [1].' }])
    await chat$.send('what causes land loss?')
    expect(chat$.messages.value[1].text).toBe('Partition sales are the mechanism most often named [1].')
  })

  it('restores the question when a paused allowance stored nothing (P16-6)', async () => {
    const chat$ = await openThread()
    const allowance =
      'The assistant’s monthly allowance with its provider is used up. Nothing was lost — your question is still in the box.'
    mockedSend.mockRejectedValue(new ChatStreamError(allowance, 'provider-budget'))
    await chat$.send('what is in Shelby?')
    // Still in the box, exactly as the sentence says.
    expect(chat$.unsentText.value).toBe('what is in Shelby?')
    expect(chat$.messages.value).toEqual([])
    // This page is an admin's in this suite, so the banner is the admin's
    // sharper line; the reader's own sentence is `ask.spec.ts`'s case.
    expect(chat$.error.value).toMatch(/allowance for this cycle is spent/)
  })

  it('takes the question back when the server stored nothing', async () => {
    const chat$ = await openThread()
    mockedSend.mockRejectedValue(new ChatStreamError('That answer could not be put together. Try again.'))
    await chat$.send('what is in Shelby?')
    expect(chat$.messages.value).toEqual([])
    expect(chat$.unsentText.value).toBe('what is in Shelby?')
    expect(chat$.error.value).toContain('could not be put together')
  })

  it('aborts on Stop, keeping what had already arrived', async () => {
    const chat$ = await openThread()
    let seen: AbortSignal | undefined
    mockedSend.mockImplementation(
      (_chatId, _text, onEvent, signal) =>
        new Promise((_resolve, reject) => {
          seen = signal
          onEvent({ type: 'text', text: 'Three parcels' })
          signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
        }),
    )
    const turn = chat$.send('what is in Shelby?')
    await nextTick()
    chat$.stop()
    await turn
    expect(seen?.aborted).toBe(true)
    expect(chat$.streaming.value).toBe(false)
    expect(chat$.messages.value[1]).toMatchObject({ text: 'Three parcels', pending: false, stopped: true })
    expect(chat$.error.value).toBe('')
  })
})

/**
 * P16-? — Netlify's `/api/*` proxy buffers a long chat turn and gives up
 * around 28s while the server keeps writing and finishes anyway
 * (docs/DATA-AND-DEPLOY.md). `sendMessage` reports that as `StreamCutError`,
 * and the turn recovers from the thread instead of surfacing it as a dead
 * end. `pollForAnswer` is mocked (see the module mock above) — its own
 * interval/deadline/abort behaviour is `lib/__tests__/libraryChat.spec.ts`'s
 * job; this only pins how a turn REACTS to what it resolves with.
 */
describe('recovering from a cut stream', () => {
  it('shows the "still answering" bubble, then renders the recovered answer exactly as a done event would', async () => {
    const chat$ = await openThread()
    mockedSend.mockRejectedValueOnce(new StreamCutError())
    const recoveredUser: ChatMessage = { id: 50, role: 'user', text: 'what is in Shelby?', toolCalls: [], citations: [], createdAt: 'a' }
    const recoveredAnswer: ChatMessage = {
      id: 51,
      role: 'assistant',
      text: 'Three parcels are in Shelby [1].',
      toolCalls: [],
      citations: [{ n: 1, slug: 'parcels', kind: 'dataset', title: 'Parcels', href: '/library/parcels', snippet: 'One row per parcel.', cited: true }],
      createdAt: 'b',
    }
    let sawRecovering = false
    mockedPoll.mockImplementationOnce(async (_chatId, _afterCount) => {
      // By the time the poll is under way, the bubble already reads the
      // recovering line and the composer is usable again (`streaming` false).
      sawRecovering = chat$.recovering.value && !chat$.streaming.value && chat$.messages.value[1].text === STREAM_RECOVERING_TEXT
      return { user: recoveredUser, assistant: recoveredAnswer }
    })

    await chat$.send('what is in Shelby?')

    expect(sawRecovering).toBe(true)
    expect(mockedPoll).toHaveBeenCalledWith(1, 0, expect.objectContaining({ signal: expect.any(AbortSignal) }))
    expect(chat$.recovering.value).toBe(false)
    expect(chat$.streaming.value).toBe(false)
    expect(chat$.error.value).toBe('')
    const [question, answer] = chat$.messages.value
    expect(question).toMatchObject({ id: 50 })
    expect(answer).toMatchObject({ id: 51, text: 'Three parcels are in Shelby [1].', pending: false })
    expect(answer.citations).toHaveLength(1)
  })

  it('tells the reader the saved copy did not arrive once the poll gives up', async () => {
    const chat$ = await openThread()
    mockedSend.mockRejectedValueOnce(new StreamCutError())
    mockedPoll.mockResolvedValueOnce(null)

    await chat$.send('what is in Shelby?')

    expect(chat$.messages.value).toHaveLength(2)
    expect(chat$.messages.value[1]).toMatchObject({ text: STREAM_RECOVERY_FAILED_TEXT, pending: false })
    expect(chat$.error.value).toBe(STREAM_RECOVERY_FAILED_TEXT)
    expect(chat$.recovering.value).toBe(false)
    expect(chat$.streaming.value).toBe(false)
  })

  it('puts the server’s own honesty line in the banner when that is the recovered message', async () => {
    const chat$ = await openThread()
    mockedSend.mockRejectedValueOnce(new StreamCutError())
    const honesty = 'The answering service is unavailable right now. Please try again in a minute.'
    mockedPoll.mockResolvedValueOnce({
      user: null,
      assistant: { id: 60, role: 'assistant', text: honesty, toolCalls: [], citations: [], createdAt: 'z' },
    })

    await chat$.send('what is in Shelby?')

    expect(chat$.messages.value[1]).toMatchObject({ id: 60, text: honesty, pending: false })
    expect(chat$.error.value).toBe(honesty)
  })

  it('still surfaces a real error event rather than recovering from it', async () => {
    const chat$ = await openThread()
    mockedSend.mockRejectedValueOnce(new ChatStreamError('That answer could not be put together. Try again.'))

    await chat$.send('what is in Shelby?')

    expect(mockedPoll).not.toHaveBeenCalled()
    expect(chat$.recovering.value).toBe(false)
    expect(chat$.messages.value).toEqual([])
    expect(chat$.unsentText.value).toBe('what is in Shelby?')
    expect(chat$.error.value).toContain('could not be put together')
  })

  it('lets a second send cancel a recovery poll rather than queueing behind it', async () => {
    const chat$ = await openThread()
    mockedSend.mockRejectedValueOnce(new StreamCutError())
    const deferred: { resolve?: (value: RecoveredTurn | null) => void } = {}
    mockedPoll.mockImplementationOnce(() => new Promise<RecoveredTurn | null>(resolve => (deferred.resolve = resolve)))

    const first = chat$.send('what is in Shelby?')
    await flushPromises()
    expect(chat$.streaming.value).toBe(false)
    expect(chat$.recovering.value).toBe(true)
    expect(chat$.messages.value[1].text).toBe(STREAM_RECOVERING_TEXT)
    const firstSignal = mockedPoll.mock.calls[0][2]?.signal
    expect(firstSignal?.aborted).toBe(false)

    // A second question, asked while the first is still being recovered.
    streams([{ type: 'text', text: 'Two organizations [1].' }])
    await chat$.send('how many organizations are in Georgia?')

    expect(firstSignal?.aborted).toBe(true)
    expect(mockedSend).toHaveBeenCalledTimes(2)
    expect(chat$.recovering.value).toBe(false)
    expect(chat$.streaming.value).toBe(false)
    expect(chat$.messages.value).toHaveLength(4)
    expect(chat$.messages.value[3]).toMatchObject({ text: 'Two organizations [1].', pending: false })

    // The abandoned poll settling late must not touch the new turn's state —
    // nothing is left running after this, either (docs/TESTING.md).
    deferred.resolve?.({ user: null, assistant: { id: 99, role: 'assistant', text: 'late', toolCalls: [], citations: [], createdAt: 'z' } })
    await first
    await nextTick()
    expect(chat$.messages.value).toHaveLength(4)
    expect(chat$.messages.value[3].text).toBe('Two organizations [1].')
  })
})

describe('proposed writes', () => {
  async function threadWithProposal() {
    const chat$ = await openThread()
    streams([{ type: 'proposed_action', action: PROPOSAL }, { type: 'text', text: 'I can write that note.' }])
    await chat$.send('note that down')
    return chat$
  }

  it('runs the stored proposal and appends what came back', async () => {
    const chat$ = await threadWithProposal()
    const confirmed: ChatToolCall = { ...PROPOSAL, status: 'confirmed', result: { slug: 'shelby-follow-up', href: '/library/shelby-follow-up' } }
    const outcome: ChatMessage = { id: 20, role: 'tool', text: 'Write a note “Shelby follow-up” — done.', toolCalls: [confirmed], citations: [], createdAt: 'c' }
    mockedConfirm.mockResolvedValue({ ok: true, action: confirmed, message: outcome })

    await chat$.runAction('a1')
    expect(mockedConfirm).toHaveBeenCalledWith(1, 'a1')
    expect(chat$.messages.value[1].toolCalls[0].status).toBe('confirmed')
    expect(chat$.messages.value[2]).toMatchObject({ id: 20, role: 'tool' })
    expect(chat$.actionError.value).toBe('')
    expect(chat$.runningActions.value).toEqual([])
  })

  it('reports a refused write and keeps the message it left in the thread', async () => {
    const chat$ = await threadWithProposal()
    const failed: ChatToolCall = { ...PROPOSAL, status: 'failed' }
    mockedConfirm.mockResolvedValue({
      ok: false,
      error: 'There is no page by that slug.',
      action: failed,
      message: { id: 21, role: 'tool', text: 'did not run', toolCalls: [failed], citations: [], createdAt: 'c' },
    })
    await chat$.runAction('a1')
    expect(chat$.actionError.value).toBe('There is no page by that slug.')
    expect(chat$.messages.value[1].toolCalls[0].status).toBe('failed')
    expect(chat$.messages.value).toHaveLength(3)
  })

  it('marks the action running while the confirm is in flight, and only once', async () => {
    const chat$ = await threadWithProposal()
    mockedConfirm.mockReturnValue(new Promise(() => {}))
    void chat$.runAction('a1')
    await nextTick()
    expect(chat$.runningActions.value).toEqual(['a1'])
    void chat$.runAction('a1')
    expect(mockedConfirm).toHaveBeenCalledTimes(1)
  })

  it('names the four states a proposal can be in', () => {
    expect(actionStateOf(PROPOSAL, [])).toBe('proposed')
    expect(actionStateOf(PROPOSAL, ['a1'])).toBe('running')
    expect(actionStateOf({ ...PROPOSAL, status: 'confirmed' }, [])).toBe('done')
    expect(actionStateOf({ ...PROPOSAL, status: 'failed' }, [])).toBe('failed')
  })
})
