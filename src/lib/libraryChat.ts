/**
 * Chat with the library (P6-7b) — the client half of `docs/CHAT.md`.
 *
 * Seven routes and one stream. Everything goes through `internalFetch`, so
 * the session cookie, the CSRF header and the API base URL are the same ones
 * the rest of the internal app uses; nothing here knows where the server is.
 *
 * Two shapes are worth reading before the code:
 *
 *  - **The answer is a stream.** `POST /api/chats/:id/messages` answers 200
 *    with newline-delimited JSON, one event object per line. `sendMessage`
 *    hands each event to a callback as it lands and resolves on `done`.
 *  - **Writes are proposals.** The model never changes the library; it emits
 *    a `proposed_action` and waits. `confirmAction` is the only thing that
 *    runs one, and it runs the arguments the person was shown.
 *
 * Failures reuse Ask's own error type and sentences (`lib/ask.ts`): the two
 * pages answer the same kinds of question against the same budget and the
 * same model, so a reader should get the same words when either is down.
 */
import { internalFetch } from './apiBase'
// Type-only, so this adds no module edge to the bundle: `entity` IS a
// `MapFocus` (a layer id and the label of one record on it) and there is no
// second definition of that pair.
import type { MapFocus, MapOrigin } from './mapDeepLinks'
import {
  AskRequestError,
  askErrorMessage,
  ADMIN_REASON_TEXT,
  type AskErrorOptions,
  type AskFailureReason,
  type AskSource,
} from './ask'

// --- Shapes (docs/CHAT.md §4) ----------------------------------------------

export interface Chat {
  id: number
  title: string
  createdAt: string
  updatedAt: string
}

export type ChatRole = 'user' | 'assistant' | 'tool' | 'summary'

/** The server's caps, mirrored so the page can stop a message the route
 *  would only refuse (docs/CHAT.md §1). */
export const MESSAGE_MAX_CHARS = 2_000
export const CHAT_TITLE_MAX = 120

/** `running` exists only on the wire, while a read is in flight. */
export type ChatToolStatus = 'running' | 'done' | 'failed' | 'proposed' | 'confirmed'

/**
 * What the chat page tells the server it is showing (P14-3).
 *
 * Capped and plain on purpose: the server resolves every id against its own
 * registry and drops what it cannot name, so this is a set of pointers, not
 * text the page gets to put in the prompt.
 */
export interface PaneContext {
  layers: { id: string; weight?: number }[]
  filters: { layerId: string; min?: number; max?: number }[]
  states: string[]
  limit: number | null
  county: { geoId: string } | null
  /**
   * MW-6: the focused record, as the layer it is drawn on plus the label that
   * layer gives it. A POINTER and a quotation: the id is resolved against the
   * server's own registry, and the label is the dataset's own words, which the
   * server cleans, clips and quotes rather than trusting (`viewContext.ts`).
   */
  entity?: MapFocus | null
  /** MW-6: the camera, `[lng, lat]` in Mapbox's own order, and the zoom. The
   *  server renders it as the county it is pointed at, never as numbers. */
  viewport?: { center: [number, number]; zoom: number } | null
  /**
   * MW-6: the library page this map was opened from.
   *
   * Carried because the spec's current-view shape names it and a host already
   * knows it, and read by nothing yet: `renderPaneContext` has no line for it,
   * and a TITLE is a name this client made up — the one thing the server's
   * resolution rule will not put in a prompt. It travels as state, not as
   * authority.
   */
  origin?: MapOrigin | null
}

export interface ChatToolCall {
  /** What the confirm route addresses. */
  id: string
  tool: string
  /** `client` runs HERE rather than on the server (P14-1) — the map tools
   *  drive this page's canvas, which the server cannot reach. */
  kind: 'read' | 'write' | 'client'
  status: ChatToolStatus
  /** One line, already written for a reader. */
  summary: string
  /** The id of the thing the line names, when it names one: for the hover. */
  ref?: string
  /** Writes: what would run / did run. Client tools: what to run here. */
  args?: Record<string, unknown>
  /** Writes: what running it returned. */
  result?: Record<string, unknown>
}

/**
 * The same numbered source Ask cites with — one shape, one renderer.
 *
 * P16-9: `kind` gained `'web'`, a page the assistant fetched from the open
 * web, and with it `url`. It is the one citation whose link leaves the app,
 * so `ChatMessageItem` renders it as an external anchor and `openTargetFor`
 * ignores it the way it ignores every other off-site link.
 */
export type ChatCitation = AskSource & { url?: string }

export interface ChatMessage {
  id: number
  role: ChatRole
  /**
   * The answer as the READER gets it.
   *
   * P16-26: on an assistant message that is the restored text — the model's
   * prose with any reference it dropped put back, `[Title](/path)` for a
   * thing the turn touched. What the model wrote stays on the server
   * (`meta.textRaw`); there is one answer here, and `renderMarkdown` turns
   * every in-app link in it into a reference.
   */
  text: string
  toolCalls: ChatToolCall[]
  citations: ChatCitation[]
  createdAt: string
  /**
   * Who answered this message (P16-6, P16-13). Carried on a LOADED thread's
   * assistant messages the same way it is carried on the `done` event of a
   * turn in flight — `GET /api/chats/:id` reads it off `meta.served`
   * (`server/src/routes/libraryChat.ts`'s `publicMessage()`) so reopening a
   * thread shows the same provenance line the live turn did. Absent on
   * every other role, and on an assistant message stored before P16-6.
   */
  served?: ChatServed
}

/** One tool line, and how many identical calls it stands for. */
export interface ChatToolLine {
  call: ChatToolCall
  times: number
}

/** Calls worth one line: the same tool, saying the same thing, that ended the
 *  same way. A running one is never folded: its clock is its own. */
export function foldToolCalls(calls: readonly ChatToolCall[]): ChatToolLine[] {
  const lines: ChatToolLine[] = []
  const seen = new Map<string, ChatToolLine>()
  for (const call of calls) {
    const key = JSON.stringify([call.tool, call.status, call.summary, call.ref ?? ''])
    const line = call.status === 'running' ? undefined : seen.get(key)
    if (!line) {
      const made = { call, times: 1 }
      lines.push(made)
      if (call.status !== 'running') seen.set(key, made)
      continue
    }
    line.times += 1
    line.call = { ...line.call, ...(joinResults(line.call.result, call.result) ?? {}) }
  }
  return lines
}

/** Two results of one query, as one table: the rows of both, each once. */
function joinResults(
  a: Record<string, unknown> | undefined,
  b: Record<string, unknown> | undefined,
): { result: Record<string, unknown> } | null {
  if (!b) return null
  if (!a) return { result: b }
  if (JSON.stringify(a.columns) !== JSON.stringify(b.columns)) return null
  const rowsOf = (r: Record<string, unknown>) => (Array.isArray(r.rows) ? (r.rows as unknown[]) : [])
  const had = new Set(rowsOf(a).map(row => JSON.stringify(row)))
  const added = rowsOf(b).filter(row => !had.has(JSON.stringify(row)))
  const total = (r: Record<string, unknown>) => (typeof r.total === 'number' ? r.total : rowsOf(r).length)
  return {
    result: { ...a, rows: [...rowsOf(a), ...added], total: added.length ? total(a) + total(b) - (rowsOf(b).length - added.length) : total(a) },
  }
}

// --- The stream's events (docs/CHAT.md §3) ---------------------------------

export interface ChatTextEvent {
  type: 'text'
  text: string
}

export interface ChatToolCallEvent {
  type: 'tool_call'
  phase: 'started' | 'finished'
  call: ChatToolCall
}

export interface ChatProposedActionEvent {
  type: 'proposed_action'
  action: ChatToolCall
}

export interface ChatCitationsEvent {
  type: 'citations'
  citations: ChatCitation[]
}

/**
 * Who answered a turn (P16-6).
 *
 * The route the server asked (`model`, `provider`) and who actually served it
 * — which differ when a provider's budget paused mid-turn and the fallback
 * finished it, and when a gateway rerouted us. Nothing renders it yet
 * (P16-13); it is kept on the message so that ticket has it for a thread
 * loaded from the server as well as for the turn in flight.
 */
export interface ChatServed {
  model: string
  provider: string
  servedModel: string
  servedProvider: string
  fellBack: boolean
}

export interface ChatDoneEvent {
  type: 'done'
  chatId: number
  messageId: number
  userMessageId?: number
  /** Absent from an older server, which is why it is optional. */
  served?: ChatServed
  /**
   * The final answer — the model's prose with any reference the server's
   * restore pass put back (P16-26). The `text` events already on the wire
   * are the model's own, unlinked where the pass had something to add;
   * applying this one closes that gap so a reader watching the turn land
   * sees the same thing a reload would show. Absent from an older server,
   * which is why it is optional — a page that ignores it still shows the
   * unrestored text, exactly as it did before this field existed.
   */
  text?: string
}

export interface ChatErrorEvent {
  type: 'error'
  error: string
  /** Admins only (P5-75): which failure it was, so they can go and fix it. */
  reason?: AskFailureReason
  /** Present when the turn was still stored — the honesty line is an answer. */
  messageId?: number
}

export type ChatEvent =
  | ChatTextEvent
  | ChatToolCallEvent
  | ChatProposedActionEvent
  | ChatCitationsEvent
  | ChatDoneEvent
  | ChatErrorEvent

const EVENT_TYPES = new Set(['text', 'tool_call', 'proposed_action', 'citations', 'done', 'error'])

/** A line that is not one of our events is skipped rather than fatal: a new
 *  server event type must never break an old page mid-answer. */
function asEvent(value: unknown): ChatEvent | null {
  const type = (value as { type?: unknown } | null)?.type
  return typeof type === 'string' && EVENT_TYPES.has(type) ? (value as ChatEvent) : null
}

// --- Failures ---------------------------------------------------------------

/** The four reasons, taken from Ask's own table so the two cannot drift. */
const FAILURE_REASONS = Object.keys(ADMIN_REASON_TEXT) as AskFailureReason[]

function failureReasonIn(body: unknown): AskFailureReason | undefined {
  const reason = (body as { reason?: unknown } | null)?.reason
  return FAILURE_REASONS.find(known => known === reason)
}

/** The server's word for "no database, no bucket". True, and not a sentence
 *  anybody can act on, so it is replaced once, here. */
const LIBRARY_DOWN = 'library unavailable'
export const LIBRARY_DOWN_TEXT = 'The library is not available right now. Please try again in a minute.'
export const CHAT_NOT_FOUND_TEXT = 'That conversation is not there any more.'
export const STREAM_CUT_TEXT = 'The answer stopped before it finished. Please ask again.'

/**
 * An `error` event on an otherwise healthy stream. It is an `AskRequestError`
 * so `askErrorMessage` reads it exactly as it reads Ask's, and carries the id
 * of the message the server stored — its absence means nothing was stored and
 * the question can simply be sent again (docs/CHAT.md §3).
 */
export class ChatStreamError extends AskRequestError {
  constructor(message: string, reason?: AskFailureReason, public readonly messageId?: number) {
    super(503, message, reason)
    this.name = 'ChatStreamError'
  }
}

/**
 * A stream that stopped carrying bytes before a terminal event arrived — no
 * `done`, no `error`, nothing. This is NOT the same failure as `error`: the
 * turn is not necessarily dead. Netlify's `/api/*` proxy rewrite buffers and
 * gives up on a long chat turn at roughly the same ~28s mark documented for
 * reindex (`docs/DATA-AND-DEPLOY.md`, "Reindex after a push"), while the
 * server keeps writing and finishes regardless — `appendMessage` runs before
 * the server's own `done` line goes out, so the answer this is thrown for may
 * already be sitting in the thread. `useLibraryChat` catches this one
 * specifically and polls for it (`pollForAnswer`, below) instead of
 * surfacing a dead end.
 *
 * Thrown at both places a stream can end without a terminal event: no body
 * at all, and a body that read to completion without one. A network error
 * while reading — the connection itself dropping mid-stream — is the same
 * failure by the same reasoning, so `sendMessage` folds it into the second
 * site rather than letting the raw error escape.
 */
export class StreamCutError extends AskRequestError {
  constructor(message: string = STREAM_CUT_TEXT) {
    super(502, message)
    this.name = 'StreamCutError'
  }
}

async function refusalOf(res: Response): Promise<AskRequestError> {
  let message = ''
  let reason: AskFailureReason | undefined
  try {
    const body: unknown = await res.json()
    const raw = (body as { error?: unknown } | null)?.error
    if (typeof raw === 'string') message = raw === LIBRARY_DOWN ? LIBRARY_DOWN_TEXT : raw
    reason = failureReasonIn(body)
  } catch {
    /* non-JSON body — the status is all we have */
  }
  return new AskRequestError(res.status, message, reason)
}

/**
 * The sentence to show for a failed chat call. Ask's helper does the work —
 * budget, session, rate limit, and the admin-only "why the model is down" —
 * and the one status it has never seen is added here.
 */
export function chatErrorMessage(err: unknown, options: AskErrorOptions = {}): string {
  if (err instanceof AskRequestError && err.status === 404) return CHAT_NOT_FOUND_TEXT
  return askErrorMessage(err, options)
}

/** True when a promise rejected because the caller aborted it (Stop, or
 *  leaving the page), which is not a failure worth a sentence. */
export function isAbortError(err: unknown): boolean {
  return err instanceof DOMException ? err.name === 'AbortError' : (err as Error | null)?.name === 'AbortError'
}

// --- Threads ----------------------------------------------------------------

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  let res: Response
  try {
    res = await internalFetch(path, init)
  } catch {
    throw new AskRequestError(0, 'offline')
  }
  if (!res.ok) throw await refusalOf(res)
  return (await res.json()) as T
}

function jsonInit(method: string, body?: unknown): RequestInit {
  return {
    method,
    ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  }
}

export async function listChats(): Promise<Chat[]> {
  const { chats } = await request<{ chats: Chat[] }>('/api/chats')
  return chats ?? []
}

/** `message` only NAMES the thread (docs/CHAT.md §2) — it is not stored and
 *  not sent to the model. Send it separately. */
export async function createChat(options: { title?: string; message?: string } = {}): Promise<Chat> {
  const { chat } = await request<{ chat: Chat }>('/api/chats', jsonInit('POST', options))
  return chat
}

export async function getChat(chatId: number): Promise<{ chat: Chat; messages: ChatMessage[] }> {
  const body = await request<{ chat: Chat; messages: ChatMessage[] }>(`/api/chats/${chatId}`)
  return { chat: body.chat, messages: body.messages ?? [] }
}

export async function renameChat(chatId: number, title: string): Promise<Chat> {
  const { chat } = await request<{ chat: Chat }>(`/api/chats/${chatId}`, jsonInit('PATCH', { title }))
  return chat
}

/** Archive: the thread stops being listed and stops being readable, and the
 *  record of what was run from it survives. */
export async function archiveChat(chatId: number): Promise<void> {
  await request<{ archived: true }>(`/api/chats/${chatId}`, jsonInit('DELETE'))
}

// --- Confirming a write -----------------------------------------------------

/**
 * A confirm has four honest outcomes and only one of them is an exception, so
 * it returns a result rather than throwing: a write that RAN and was refused
 * (400) still leaves a message in the thread, and the page has to show it.
 */
export interface ConfirmResult {
  ok: boolean
  /** The sentence to show when `ok` is false. */
  error?: string
  /** The action in its new state — replace the proposal with it. */
  action?: ChatToolCall
  /** Append to the thread when present; the assistant reads it next turn. */
  message?: ChatMessage
}

export async function confirmAction(chatId: number, actionId: string): Promise<ConfirmResult> {
  const path = `/api/chats/${chatId}/actions/${encodeURIComponent(actionId)}/confirm`
  let res: Response
  try {
    res = await internalFetch(path, { method: 'POST' })
  } catch {
    throw new AskRequestError(0, 'offline')
  }
  let body: { error?: string; action?: ChatToolCall; message?: ChatMessage } = {}
  try {
    body = (await res.json()) as typeof body
  } catch {
    /* non-JSON body */
  }
  if (res.ok) return { ok: true, action: body.action, message: body.message }
  const error =
    res.status === 404
      ? 'That proposal is not in this conversation any more.'
      : body.error || 'That could not be run. Please try again.'
  return { ok: false, error, action: body.action, message: body.message }
}

// --- The stream -------------------------------------------------------------

/**
 * Send a message and read the answer as it arrives.
 *
 * The body is NDJSON: complete JSON objects separated by newlines, flushed as
 * they happen. A chunk can end anywhere, including mid-line, so the tail of
 * each chunk is carried into the next one and only whole lines are parsed.
 *
 * Resolves on `done`. Rejects on `error`, on a non-2xx (the refusal arrives
 * as JSON before the stream starts), and on a stream that ends with neither —
 * exactly one terminal event ends every healthy stream.
 */
export async function sendMessage(
  chatId: number,
  text: string,
  onEvent: (event: ChatEvent) => void,
  signal?: AbortSignal,
  /** P11-9: the working set this turn is scoped to, or '' for the library. */
  workingSet = '',
  /** P14-2: whether this page can show a map. A reader without a pane is not
   *  offered the four tools that draw on one. */
  mapPane = true,
  /** P14-3: what that pane is showing right now. Omitted when it is shut. */
  pane?: PaneContext | null,
): Promise<ChatDoneEvent> {
  let res: Response
  try {
    res = await internalFetch(`/api/chats/${chatId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text,
        ...(workingSet ? { workingSet } : {}),
        ...(mapPane ? {} : { mapPane: false }),
        ...(pane ? { pane } : {}),
      }),
      ...(signal ? { signal } : {}),
    })
  } catch (err) {
    if (isAbortError(err)) throw err
    throw new AskRequestError(0, 'offline')
  }
  if (!res.ok) throw await refusalOf(res)
  if (!res.body) throw new StreamCutError()

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let done: ChatDoneEvent | null = null

  /** One line in, the terminal event out when this was it. Throws on `error`. */
  const handle = (line: string): ChatDoneEvent | null => {
    const trimmed = line.trim()
    if (!trimmed) return null
    let parsed: unknown
    try {
      parsed = JSON.parse(trimmed)
    } catch {
      return null // a line we cannot read is skipped, never fatal
    }
    const event = asEvent(parsed)
    if (!event) return null
    if (event.type === 'error') throw new ChatStreamError(event.error, event.reason, event.messageId)
    onEvent(event)
    return event.type === 'done' ? event : null
  }

  try {
    while (!done) {
      const { value, done: finished } = await reader.read()
      if (finished) {
        done = handle(buffer)
        break
      }
      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const line of lines) done = handle(line) ?? done
    }
  } catch (err) {
    // An abort rejects as itself (today's behaviour), and a real `error`
    // event is `ChatStreamError`, already thrown by `handle` — neither is a
    // cut. Anything else here is `reader.read()` or the decoder failing
    // mid-stream: the connection dropped before any terminal event arrived,
    // which `done` being unset below already means for a stream that just
    // stopped. Fold the two into one ending rather than letting the raw
    // network error escape.
    if (isAbortError(err) || err instanceof ChatStreamError) throw err
  } finally {
    // Nothing more will be read from this body, whether we finished, threw or
    // were aborted; releasing the lock lets the connection be reclaimed.
    try {
      reader.releaseLock()
    } catch {
      /* already released */
    }
  }

  if (!done) throw new StreamCutError()
  return done
}

// --- Recovering a cut stream -------------------------------------------------
// `StreamCutError` means the stream died, not the turn — the server may have
// already finished and saved it. Rather than tell the reader to ask again,
// `useLibraryChat` polls the thread itself for the answer that got cut off.

/** The bubble shown while a cut stream is being recovered from the thread. */
export const STREAM_RECOVERING_TEXT =
  'Still answering — the connection dropped, but the answer is being finished.'

/** Shown when nothing turned up before the deadline (or the poll itself kept
 *  failing) — a different sentence from `STREAM_CUT_TEXT`, because by this
 *  point "ask again" risks a duplicate of a question the server may still
 *  hold. */
export const STREAM_RECOVERY_FAILED_TEXT =
  'The answer stopped before it finished, and the saved copy did not arrive. Reload the thread or ask again.'

/** A poll every three seconds, for up to 150 — long enough for the turn Nick
 *  hit on 2026-12-08 (40.9s) several times over, short enough that a reader
 *  is never left wondering past 2-3 minutes. */
export const CHAT_RECOVERY_POLL_MS = 3_000
export const CHAT_RECOVERY_DEADLINE_MS = 150_000

/**
 * The server's own "the turn could not be finished" sentences — `chatLoop.ts`'s
 * `MODEL_UNAVAILABLE` and `MODEL_BUDGET_SPENT`, repeated here rather than
 * imported for the same reason the server repeats Ask's: a client never
 * depends on a server module. Used only so a recovered turn that turns out to
 * be the server's own honesty line can also put that sentence in the banner —
 * exactly what a live stream's `error` event (with a `messageId`) already
 * does (docs/CHAT.md §3). The pair is kept either way; this only decides
 * whether the banner says why.
 */
const SERVER_HONESTY_LINES = new Set([
  'The answering service is unavailable right now. Please try again in a minute.',
  'The assistant’s monthly allowance with its provider is used up. Nothing was lost — your question is still in the box.',
])

/** Whether a stored assistant message IS one of the server's own honesty
 *  lines, rather than an answer the model actually produced. */
export function isServerHonestyLine(text: string): boolean {
  return SERVER_HONESTY_LINES.has(text)
}

export interface ChatRecoveryOptions {
  intervalMs?: number
  deadlineMs?: number
  signal?: AbortSignal
  /** Overridable so a spec resolves at once rather than racing a real timer
   *  (docs/TESTING.md: no timers in specs). */
  wait?: (ms: number, signal?: AbortSignal) => Promise<void>
}

/** `setTimeout`, cut short by an abort rather than rejecting on one — the
 *  caller re-checks `signal.aborted` after every await and throws there, so
 *  there is exactly one place that happens. */
function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    const timer = setTimeout(resolve, ms)
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer)
        resolve()
      },
      { once: true },
    )
  })
}

export interface RecoveredTurn {
  /** The stored question, when it could be found at the expected position —
   *  absent only means the id could not be confirmed; the thread fetch still
   *  found an assistant message after it. */
  user: ChatMessage | null
  assistant: ChatMessage
}

/**
 * Poll a thread for the answer a cut stream was going to deliver.
 *
 * `afterCount` is how many messages the thread held before this turn's
 * question was sent — the recovered pair is the first user/assistant
 * messages at or past that point, same test `docs/CHAT.md` describes for a
 * live turn's `done`. Resolves with it, or `null` once `deadlineMs` passes
 * with nothing new. Rejects only when `signal` fires — a second send, or
 * leaving the thread (`useLibraryChat.stop`) — and `isAbortError` reads that
 * rejection the same way it reads a stopped stream's.
 */
export async function pollForAnswer(
  chatId: number,
  afterCount: number,
  options: ChatRecoveryOptions = {},
): Promise<RecoveredTurn | null> {
  const interval = options.intervalMs ?? CHAT_RECOVERY_POLL_MS
  const deadline = options.deadlineMs ?? CHAT_RECOVERY_DEADLINE_MS
  const sleep = options.wait ?? wait
  const signal = options.signal
  const startedAt = Date.now()

  while (Date.now() - startedAt < deadline) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
    await sleep(interval, signal)
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')

    const { messages } = await getChat(chatId)
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')

    const tail = messages.slice(afterCount)
    const assistant = tail.find(message => message.role === 'assistant')
    if (assistant) return { user: tail.find(message => message.role === 'user') ?? null, assistant }
  }
  return null
}

// --- "Open" (spec E.17) -----------------------------------------------------
// An answer that ran an analysis should offer the analysis, not a description
// of it. Three places carry that link, in the order they are trusted:
// a write the person confirmed, a cited source that IS an analysis, and a
// link the answer itself wrote.

/** The routes that are an analysis rather than a piece of the library. */
const ANALYSIS_ROUTES: Array<{ test: RegExp; label: string }> = [
  { test: /^\/views\/[^\s)]+/, label: 'Open the saved view' },
  { test: /^\/\?view=[^\s)]+/, label: 'Open the saved view' },
  { test: /^\/place(\/|\?|$)/, label: 'Open the report' },
  { test: /^\/compare(\/|\?|$)/, label: 'Open the comparison' },
]

/** Citation kinds that are themselves an analysis. */
const ANALYSIS_KINDS = new Set(['view', 'place', 'report'])

export interface ChatOpenTarget {
  /** A same-origin path — Open is always a link inside this app. */
  href: string
  label: string
  /**
   * P14-7: the saved view's slug, when the target is one. A view is exactly
   * what the map pane is for, and every one of these four routes navigates
   * AWAY from the conversation — so a page with a pane can offer to draw it
   * here instead.
   */
  viewSlug?: string
}

/**
 * This app's path for a link, or null when the link points somewhere else.
 *
 * The server writes absolute links (`appUrl`) into tool results; a citation
 * href is already a path. Both should open in the app when they can, and an
 * off-site link is never one of our analyses however its path reads.
 */
export function toAppPath(href: string): string | null {
  if (href.startsWith('//') || href.includes('\\')) return null
  if (href.startsWith('/')) return href
  try {
    const url = new URL(href)
    const origin = typeof window === 'undefined' ? '' : window.location.origin
    return origin && url.origin === origin ? `${url.pathname}${url.search}${url.hash}` : null
  } catch {
    return null
  }
}

function routeLabel(path: string): string | null {
  return ANALYSIS_ROUTES.find(route => route.test.test(path))?.label ?? null
}

/** The saved view a path names, if it names one. Both spellings: the route
 *  shim at `/views/<slug>` and the public map's `/?view=<slug>`. */
export function viewSlugIn(path: string): string {
  const direct = /^\/views\/([^/?#\s)]+)/.exec(path)
  if (direct) return decodeURIComponent(direct[1])
  const query = /^\/\?view=([^&#\s)]+)/.exec(path)
  return query ? decodeURIComponent(query[1]) : ''
}

/** Every link in a piece of markdown, in the order they were written. */
function linksIn(markdown: string): string[] {
  return [...markdown.matchAll(/\]\(([^)\s]+)\)/g)].map(match => match[1])
}

/**
 * What this answer's **Open** button opens, or null when the answer did not
 * produce an analysis. Pure, so the view has nothing to decide.
 */
export function openTargetFor(message: Pick<ChatMessage, 'text' | 'toolCalls' | 'citations'>): ChatOpenTarget | null {
  const candidates: string[] = []

  for (const call of message.toolCalls) {
    if (call.status !== 'confirmed') continue
    const href = call.result?.href
    if (typeof href === 'string' && href) candidates.push(href)
  }
  for (const citation of message.citations) {
    if (ANALYSIS_KINDS.has(citation.kind) && citation.href) candidates.push(citation.href)
  }
  candidates.push(...linksIn(message.text))

  for (const candidate of candidates) {
    const href = toAppPath(candidate)
    const label = href && routeLabel(href)
    if (href && label) {
      const viewSlug = viewSlugIn(href)
      return { href, label, ...(viewSlug ? { viewSlug } : {}) }
    }
  }
  return null
}
