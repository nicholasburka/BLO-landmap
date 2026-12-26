/**
 * The state behind `/chat` (P6-7b).
 *
 * One page, one conversation at a time. Everything the view renders lives
 * here: the thread list, the messages of the open thread, the answer being
 * written as it streams, and the proposals waiting for a person to say yes.
 *
 * The interesting part is the turn. A message sent is three things at once —
 * a question that should appear the instant it is typed, an answer assembled
 * from `text` deltas, and a list of tool calls that fill in as they finish —
 * so both halves go into `messages` straight away with temporary ids and are
 * filled in by the stream. `done` stamps the real ids; an `error` decides
 * whether the turn survives:
 *
 *  - with a `messageId`, the server stored an answer (the honesty line is a
 *    real answer), so the pair stays and the sentence goes in the banner;
 *  - without one, nothing was stored, so the pair is removed and the text is
 *    handed back for the composer to restore — the question can just be
 *    asked again (docs/CHAT.md §3).
 *
 * A fourth outcome: the stream itself got cut — not an `error`, just silence
 * where `done` should have been. Netlify's `/api/*` proxy buffers a long chat
 * turn and gives up around 28s while the server keeps writing and finishes
 * anyway (`docs/DATA-AND-DEPLOY.md`), so `sendMessage` throwing
 * `StreamCutError` does not mean the turn failed — it means this browser lost
 * the line. Rather than show a dead end for an answer that may already be
 * sitting in the thread, the pending bubble switches to a "still answering"
 * line and the composable polls `GET /api/chats/:id` for it
 * (`lib/libraryChat.ts`'s `pollForAnswer`) until it shows up or a deadline
 * passes — at which point, and only then, it falls back to an error.
 */
import { ref, computed, type Ref, type ComputedRef } from 'vue'
import {
  archiveChat,
  chatErrorMessage,
  confirmAction,
  createChat,
  getChat,
  isAbortError,
  isServerHonestyLine,
  listChats,
  pollForAnswer,
  renameChat,
  sendMessage,
  StreamCutError,
  STREAM_RECOVERING_TEXT,
  STREAM_RECOVERY_FAILED_TEXT,
  type Chat,
  type ChatEvent,
  type ChatMessage,
  type ChatRecoveryOptions,
  type ChatToolCall,
  type PaneContext,
} from '@/lib/libraryChat'
import { recentQuestions, rememberQuestion } from '@/lib/ask'
import { useAuth } from '@/composables/useAuth'

/** The server's name for a thread nobody has titled yet. */
export const UNTITLED_CHAT = 'New chat'

export interface ChatMessageView extends ChatMessage {
  /** Still being written — the view shows a cursor and disables the composer. */
  pending?: boolean
  /** The reader pressed Stop; what is above is all that arrived here. */
  stopped?: boolean
  // `served` (P16-6) lives on `ChatMessage` itself now: a loaded thread
  // carries it from `meta.served` the same way a live turn carries it from
  // `done`, so both paths feed `ChatMessageItem`'s provenance line (P16-13)
  // through the one field.
}

/** What a proposed write is doing right now, for the card's four states. */
export type ActionState = 'proposed' | 'running' | 'done' | 'failed'

export function actionStateOf(call: ChatToolCall, running: readonly string[]): ActionState {
  if (running.includes(call.id)) return 'running'
  if (call.status === 'confirmed') return 'done'
  if (call.status === 'failed') return 'failed'
  return 'proposed'
}

export interface LibraryChat {
  threads: Ref<Chat[]>
  threadsLoading: Ref<boolean>
  threadsError: Ref<string>
  currentChatId: Ref<number | null>
  currentChat: ComputedRef<Chat | null>
  messages: Ref<ChatMessageView[]>
  messagesLoading: Ref<boolean>
  streaming: Ref<boolean>
  /** A cut stream's answer is being recovered from the thread (see the
   *  module doc comment above) — `streaming` is false by this point, so a
   *  fresh `send` is not blocked by it the way it is blocked mid-stream. */
  recovering: Ref<boolean>
  error: Ref<string>
  actionError: Ref<string>
  runningActions: Ref<string[]>
  /** A turn the server never stored, given back so the composer can refill. */
  unsentText: Ref<string>
  loadThreads: () => Promise<void>
  openThread: (chatId: number) => Promise<void>
  startThread: () => Promise<void>
  send: (text: string, workingSet?: string) => Promise<void>
  stop: () => void
  rename: (chatId: number, title: string) => Promise<void>
  archive: (chatId: number) => Promise<void>
  runAction: (actionId: string) => Promise<void>
}

/** What a page can be told about a turn as it happens (P6-10). */
export interface LibraryChatHooks {
  /**
   * A tool the server ran, or one it is asking *this page* to run. Library
   * tools run on the server and arrive here as news; the map tools
   * (`show_layer`, `zoom_to_county`, `show_county_details`,
   * `set_query_state`) can only run where the map is, so a page with a map
   * pane executes those itself against its canvas's `ToolContext`.
   */
  onToolCall?: (call: ChatToolCall) => void
  /**
   * P14-2: whether this page can show a map right now. A page with no pane —
   * and a page whose window is narrower than the pane's breakpoint — says
   * false, and the turn is not offered the four tools that draw on one.
   */
  canShowMap?: () => boolean
  /**
   * P14-3: what the pane is showing, read at the moment the question is sent.
   * Returns null when it is shut — a closed pane has nothing to say and the
   * prompt then carries no block at all.
   */
  paneContext?: () => PaneContext | null
  /**
   * Recovery tuning for a cut stream (`StreamCutError`, `lib/libraryChat.ts`).
   * Production never sets this — the defaults are a poll every three
   * seconds for up to 150 — but a spec can shrink both, or hand in a `wait`
   * that resolves at once, instead of racing a real timer (docs/TESTING.md).
   */
  recovery?: ChatRecoveryOptions
}

export function useLibraryChat(hooks: LibraryChatHooks = {}): LibraryChat {
  const { internalUser } = useAuth()
  // P5-75: an admin is told WHY the model is down; a member cannot act on it.
  const errorOptions = computed(() => ({ isAdmin: internalUser.value?.role === 'admin' }))

  const threads = ref<Chat[]>([])
  const threadsLoading = ref(false)
  const threadsError = ref('')
  const currentChatId = ref<number | null>(null)
  const messages = ref<ChatMessageView[]>([])
  const messagesLoading = ref(false)
  const streaming = ref(false)
  const recovering = ref(false)
  const error = ref('')
  const actionError = ref('')
  const runningActions = ref<string[]>([])
  const unsentText = ref('')

  const currentChat = computed(() => threads.value.find(thread => thread.id === currentChatId.value) ?? null)

  /** Temporary ids for the two messages a turn shows before the server has
   *  named them. Negative, so they can never collide with a stored id. */
  let nextTempId = -1
  const tempId = (): number => nextTempId--

  let inFlight: AbortController | null = null
  /** Only the newest turn may write to the page. */
  let turnId = 0

  function say(err: unknown, target: Ref<string>): void {
    target.value = chatErrorMessage(err, errorOptions.value)
  }

  // --- Threads ---------------------------------------------------------------

  async function loadThreads(): Promise<void> {
    threadsLoading.value = true
    threadsError.value = ''
    try {
      threads.value = await listChats()
    } catch (err: unknown) {
      say(err, threadsError)
    } finally {
      threadsLoading.value = false
    }
  }

  /** Most recently used first, which is the order the server lists them in. */
  function touchThread(chatId: number): void {
    const index = threads.value.findIndex(thread => thread.id === chatId)
    if (index < 0) return
    const [thread] = threads.value.splice(index, 1)
    threads.value.unshift({ ...thread, updatedAt: new Date().toISOString() })
  }

  async function openThread(chatId: number): Promise<void> {
    stop()
    const id = ++turnId
    currentChatId.value = chatId
    messages.value = []
    error.value = ''
    actionError.value = ''
    messagesLoading.value = true
    try {
      const { chat, messages: stored } = await getChat(chatId)
      if (id !== turnId) return
      messages.value = stored
      // The stored title wins: the server renames an untitled thread from its
      // first question, and the list may predate that.
      const index = threads.value.findIndex(thread => thread.id === chat.id)
      if (index >= 0) threads.value[index] = chat
    } catch (err: unknown) {
      if (id !== turnId) return
      say(err, error)
    } finally {
      if (id === turnId) messagesLoading.value = false
    }
  }

  async function startThread(): Promise<void> {
    stop()
    error.value = ''
    try {
      const chat = await createChat()
      threads.value = [chat, ...threads.value]
      currentChatId.value = chat.id
      messages.value = []
      actionError.value = ''
    } catch (err: unknown) {
      say(err, error)
    }
  }

  /** An answer that cited something is what the page editor's "Insert citation"
   *  offers. Kept under `blo:ask`, which logging out clears. One already there
   *  came from an Ask box, which knew which dataset it was about; leave it. */
  function rememberIfCited(asked: string, answer: ChatMessageView): void {
    if (!answer.citations.some(source => source.cited)) return
    if (!recentQuestions().some(item => item.q === asked)) rememberQuestion(asked)
  }

  async function rename(chatId: number, title: string): Promise<void> {
    const trimmed = title.trim()
    if (!trimmed) return
    try {
      const chat = await renameChat(chatId, trimmed)
      const index = threads.value.findIndex(thread => thread.id === chatId)
      if (index >= 0) threads.value[index] = chat
    } catch (err: unknown) {
      say(err, threadsError)
    }
  }

  async function archive(chatId: number): Promise<void> {
    try {
      await archiveChat(chatId)
      threads.value = threads.value.filter(thread => thread.id !== chatId)
      if (currentChatId.value === chatId) {
        stop()
        currentChatId.value = null
        messages.value = []
      }
    } catch (err: unknown) {
      say(err, threadsError)
    }
  }

  // --- A turn ----------------------------------------------------------------

  function applyEvent(answer: ChatMessageView, event: ChatEvent): void {
    switch (event.type) {
      case 'text':
        // One delta per model round today; joined with a blank line, exactly
        // as the server joins them for the stored message.
        answer.text = answer.text ? `${answer.text}\n\n${event.text}` : event.text
        break
      case 'tool_call': {
        const index = answer.toolCalls.findIndex(call => call.id === event.call.id)
        if (index >= 0) answer.toolCalls[index] = event.call
        else answer.toolCalls.push(event.call)
        // A page with a map runs the map tools itself; everything else is
        // already done by the time the line arrives. Only the opening phase
        // fires, so a tool runs once per call.
        if (event.phase === 'started') hooks.onToolCall?.(event.call)
        break
      }
      case 'proposed_action':
        answer.toolCalls.push(event.action)
        break
      case 'citations':
        answer.citations = event.citations
        break
      default:
        break
    }
  }

  /**
   * A cut stream's answer, polled from the thread instead of surfaced as a
   * dead end (module doc comment above). Called from `send`'s catch, already
   * holding the pending pair and the controller `send` created — reused here
   * so `stop()` (Stop, leaving the thread, or a second `send`) cancels this
   * the same way it cancels a stream in flight.
   */
  async function recover(
    id: number,
    chatId: number,
    question: ChatMessageView,
    answer: ChatMessageView,
    beforeCount: number,
    controller: AbortController,
  ): Promise<void> {
    streaming.value = false
    recovering.value = true
    answer.text = STREAM_RECOVERING_TEXT
    try {
      const found = await pollForAnswer(chatId, beforeCount, { ...hooks.recovery, signal: controller.signal })
      if (id !== turnId) return
      if (found) {
        if (found.user) question.id = found.user.id
        answer.id = found.assistant.id
        answer.text = found.assistant.text
        answer.toolCalls = found.assistant.toolCalls
        answer.citations = found.assistant.citations
        answer.pending = false
        if (found.assistant.served) answer.served = found.assistant.served
        // The recovered message IS the server's own honesty line (docs/CHAT.md
        // §3) rather than an answer the model produced — the pair still
        // stays, exactly as a live stream's `error`-with-`messageId` keeps
        // it, and the banner says why the same way that path's does.
        if (isServerHonestyLine(found.assistant.text)) error.value = found.assistant.text
        rememberIfCited(question.text, answer)
        touchThread(chatId)
      } else {
        answer.pending = false
        answer.text = STREAM_RECOVERY_FAILED_TEXT
        error.value = STREAM_RECOVERY_FAILED_TEXT
      }
    } catch (err: unknown) {
      if (id !== turnId || isAbortError(err)) return
      // The poll itself failed (offline, a refusal) rather than timing out —
      // the saved copy still did not arrive, so the reader is told the same
      // thing either way.
      answer.pending = false
      answer.text = STREAM_RECOVERY_FAILED_TEXT
      error.value = STREAM_RECOVERY_FAILED_TEXT
    } finally {
      if (id === turnId) recovering.value = false
    }
  }

  async function send(text: string, workingSet = ''): Promise<void> {
    const body = text.trim()
    if (!body || streaming.value) return
    // A previous turn's cut-stream recovery may still be polling — a new
    // question cancels it rather than letting it land on state nobody is
    // reading any more (module doc comment above).
    if (recovering.value) stop()
    error.value = ''
    unsentText.value = ''

    if (currentChatId.value === null) {
      try {
        // A thread has to exist before a message can be sent to it. The text
        // is passed only to NAME it (docs/CHAT.md §2).
        const chat = await createChat({ message: body })
        threads.value = [chat, ...threads.value]
        currentChatId.value = chat.id
        messages.value = []
      } catch (err: unknown) {
        say(err, error)
        unsentText.value = body
        return
      }
    }

    const chatId = currentChatId.value
    const firstTurn = messages.value.length === 0
    const now = new Date().toISOString()
    const questionId = tempId()
    const answerId = tempId()
    const at = messages.value.length
    messages.value.push(
      { id: questionId, role: 'user', text: body, toolCalls: [], citations: [], createdAt: now },
      { id: answerId, role: 'assistant', text: '', toolCalls: [], citations: [], createdAt: now, pending: true },
    )
    // The reactive copies, not the literals above: `messages` is a deep ref,
    // so only what it hands back triggers a re-render when it is written to.
    const question = messages.value[at]
    const answer = messages.value[at + 1]

    const id = ++turnId
    const controller = new AbortController()
    inFlight = controller
    streaming.value = true
    try {
      const done = await sendMessage(
        chatId,
        body,
        event => applyEvent(answer, event),
        controller.signal,
        workingSet,
        hooks.canShowMap?.() ?? false,
        hooks.paneContext?.() ?? null,
      )
      if (id !== turnId) return
      question.id = done.userMessageId ?? question.id
      answer.id = done.messageId
      answer.pending = false
      if (done.served) answer.served = done.served
      // P16-26 follow-up: the `text` events already applied are the model's own —
      // unlinked, where the server's restore pass had a reference to add
      // back — so replace them with the final, restored answer `done`
      // carries. Absent from an older server, hence the guard; the page then
      // keeps showing exactly what it showed before this field existed.
      if (done.text !== undefined) answer.text = done.text
      rememberIfCited(body, answer)
      touchThread(chatId)
      // The server names an untitled thread from its first question; only
      // then is the list worth re-reading.
      if (firstTurn) void loadThreads()
    } catch (err: unknown) {
      if (id !== turnId) return
      if (isAbortError(err)) {
        answer.pending = false
        answer.stopped = true
        touchThread(chatId)
        return
      }
      if (err instanceof StreamCutError) {
        // Not surfaced: the stream died, not necessarily the turn. `recover`
        // owns `streaming`/`recovering` from here, and this `send` call's own
        // `finally` below still runs once it returns.
        await recover(id, chatId, question, answer, at, controller)
        return
      }
      answer.pending = false
      say(err, error)
      const storedId = (err as { messageId?: number } | null)?.messageId
      if (typeof storedId === 'number') {
        // The turn was stored — the honesty line already arrived as `text`
        // and is a real answer. Keep it.
        answer.id = storedId
        touchThread(chatId)
        return
      }
      // Nothing was stored. Take the question back and let them send it again.
      messages.value = messages.value.filter(message => message.id !== questionId && message.id !== answerId)
      unsentText.value = body
    } finally {
      if (id === turnId) {
        streaming.value = false
        recovering.value = false
        inFlight = null
      }
    }
  }

  function stop(): void {
    inFlight?.abort()
    inFlight = null
    recovering.value = false
  }

  // --- Proposals -------------------------------------------------------------

  function replaceAction(action: ChatToolCall): void {
    for (const message of messages.value) {
      const index = message.toolCalls.findIndex(call => call.id === action.id)
      if (index >= 0) message.toolCalls[index] = action
    }
  }

  /**
   * Run a write the person confirmed. The server runs the STORED proposal, so
   * nothing is passed but its id — the arguments shown are the ones that run.
   */
  async function runAction(actionId: string): Promise<void> {
    const chatId = currentChatId.value
    if (chatId === null || runningActions.value.includes(actionId)) return
    actionError.value = ''
    runningActions.value = [...runningActions.value, actionId]
    try {
      const outcome = await confirmAction(chatId, actionId)
      if (outcome.action) replaceAction(outcome.action)
      // A refused write leaves a message in the thread too: the assistant
      // reads it next turn and can talk about it instead of repeating itself.
      if (outcome.message) messages.value.push(outcome.message)
      if (!outcome.ok) actionError.value = outcome.error ?? 'That could not be done. Please try again.'
      else touchThread(chatId)
    } catch (err: unknown) {
      say(err, actionError)
    } finally {
      runningActions.value = runningActions.value.filter(id => id !== actionId)
    }
  }

  return {
    threads,
    threadsLoading,
    threadsError,
    currentChatId,
    currentChat,
    messages,
    messagesLoading,
    streaming,
    recovering,
    error,
    actionError,
    runningActions,
    unsentText,
    loadThreads,
    openThread,
    startThread,
    send,
    stop,
    rename,
    archive,
    runAction,
  }
}
