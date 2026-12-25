import './evalEnv.js'

import {
  OUTSIDE_TOOLS,
  chatTools,
  runChatTurn,
  type ChatEvent,
  type ChatTurnResult,
} from '../../src/services/chatLoop.js'
import { chatLayersContext, renderSituation } from '../../src/services/chatSituation.js'
import { getWorkingSet } from '../../src/services/libraryWorkingSets.js'
import type { ChatRow, ChatToolCall } from '../../src/services/libraryChat.js'
import type { InternalUser } from '../../src/services/internalSessions.js'
import type { ModelClient, ModelToolResult } from '../../src/services/modelClient.js'
import { caseHistory, casePane, type EvalCase } from './cases.js'
import {
  gradeAttempt,
  presenceClaim,
  type Attempt,
  type AskedCall,
  type EndedBy,
  type GradeCell,
  type PresenceClaim,
  type RefusedResult,
} from './graders.js'
import { costUsd } from './prices.js'
import { lastRound, recordingModelClient, usageTotals, type RecordedRound } from './recording.js'

/**
 * One (case, rep): the real loop, the real tools, graded (P16-10).
 *
 * This is the file that must not re-implement the app. `runChatTurn` is called
 * with the same arguments `routes/libraryChat.ts` calls it with — the same
 * situation rendering, the same `chatTools()` table, the same working-set
 * scope — because a harness that built its own loop would measure a different
 * program than the one people use.
 *
 * **Nothing can be written.** A write tool in chat becomes a `proposed_action`
 * and runs only when `confirmAction` is called. This file never calls it, and
 * never imports it, so every attempt is side-effect-free by construction
 * rather than by care.
 */

/** Per-case wall-clock ceiling. A turn is six rounds; a slow open model can
 *  take twenty seconds a round, and anything past three minutes is a hang
 *  rather than a slow answer. */
export const CASE_TIMEOUT_MS = 180_000

/** The chat and user a turn needs. Negative ids: no row exists, and nothing a
 *  read does looks one up. Same trick `starterPack.ts` used. */
const EVAL_USER: InternalUser = { id: -1, username: 'eval', role: 'internal' }

function evalChat(): ChatRow {
  const now = new Date().toISOString()
  return { id: -1, userId: -1, title: 'eval', createdAt: now, updatedAt: now, archived: false }
}

/** Why an attempt produced nothing scorable. Never a zero on a column. */
export type AttemptFailureClass = 'thrown' | 'timeout' | 'served-model' | 'model-unavailable'

export interface AttemptFailure {
  class: AttemptFailureClass
  message: string
  /** `failureOf`'s classification when the model itself was the problem. */
  code?: string
  rounds: RecordedRound[]
}

export interface SideColumns {
  /** `ChatTurnResult.roundsUsed` (P16-15) — rounds the model actually
   *  answered, straight from the loop rather than recomputed from the
   *  recording wrapper's own tally (the two agree on every scored attempt,
   *  since a round that threw never reaches a written trace — see
   *  `AttemptOutcome` below — but this is the authoritative one). */
  roundsUsed: number
  /** Calls the model ASKED for, refused ones included. */
  toolCalls: number
  /** Calls that actually ran, were proposed, or were dispatched to a browser. */
  toolCallsRun: number
  outsideCalls: number
  tokens: { input: number; output: number; cacheRead: number; reasoning: number }
  costUsd: number | null
  roundMs: number[]
  turnMs: number
  stopReason: string
  /** Any round ended at its output cap. */
  truncated: boolean
  /** Rounds the loop had to give a second chance: spent the whole cap
   *  deliberating and wrote nothing (`chatLoop.ts`, P13-5). */
  retries: number
  answerChars: number
  /**
   * References the server had to put back into the answer (P16-26) —
   * `ChatTurnResult.refsAdded`. 0 means the model wrote every link itself,
   * which is what prompt rule 8 and the reference lines in every tool result
   * are for; a high number on a model whose `answer_links` column still
   * passes means the column is passing on the pass's work, not the model's.
   *
   * Optional: a trace recorded before P16-26 carries none, and nothing in it
   * can be used to derive one — "the pass did not exist" and "the pass added
   * nothing" are different facts and must not look the same.
   */
  refsAdded?: number
  citations: number
  proposals: number
  /** `create_note` proposals among `proposals` above — rule 3's gap notes
   *  (P16-15), counted here instead of failing the `proposal` column for
   *  carrying one alongside the artefact it names the gap in. */
  gapNotes: number
  /** Every model id that answered, so a reroute is visible in the row. */
  servedModels: string[]
  /** `ChatTurnResult.endedBy` (P16-15) — the loop's own verdict on how the
   *  turn ended, which is what `delivered` reads before the text. An old
   *  trace that predates the field carries a value `regrade.ts` derived; see
   *  `deriveEndedBy` there. */
  endedBy: EndedBy
}

export interface AttemptRecord {
  caseId: string
  rep: number
  tags: string[]
  grades: Record<string, GradeCell>
  side: SideColumns
  /** The honesty label and what the answer actually claimed, for the
   *  confusion matrix `compare.ts` prints. Absent when the case makes no
   *  claim either way. */
  presence?: { label: 'present' | 'absent'; entity: string; claim: PresenceClaim }
  attempt: Attempt
  rounds: RecordedRound[]
  result: ChatTurnResult
  /** The stream as the route would have written it. */
  replay: ChatEvent[]
}

export type AttemptOutcome = { ok: true; record: AttemptRecord } | { ok: false; failure: AttemptFailure }

/** The scope, resolved from the slug exactly as the route does. */
async function resolveScope(testCase: EvalCase): Promise<{ slug: string; name: string; members: string[] } | null> {
  const slug = testCase.situation.workingSet
  if (!slug) return null
  const set = await getWorkingSet(slug).catch(() => null)
  if (!set) throw new Error(`case ${testCase.id} is scoped to the working set "${slug}", which the library does not hold`)
  return { slug: set.slug, name: set.title, members: set.datasets }
}

/**
 * Every `is_error` the loop handed back, matched to the call it answered.
 *
 * Read off `ChatTurnResult.toolResults`, which P16-6 added for exactly this:
 * the loop pushes a round's results onto `messages` AFTER sending them, so
 * the LAST round's results appear in no request — and a turn whose final act
 * was a refused call is the case `args_valid` and `unknown_tool` most need to
 * see. Reconstructing them from the newest request snapshot missed it.
 */
function refusalsOf(results: ModelToolResult[], asked: AskedCall[]): RefusedResult[] {
  const roundOf = new Map(asked.map(call => [call.id, call.round]))
  return results
    .filter(result => result.isError)
    .map(result => ({ round: roundOf.get(result.toolCallId) ?? 0, content: result.content }))
}

/** Every call the model asked for, in order, with the round it came from. */
function askedOf(rounds: RecordedRound[]): AskedCall[] {
  const asked: AskedCall[] = []
  for (const round of rounds) {
    for (const call of round.response?.toolCalls ?? []) {
      asked.push({
        round: round.index,
        id: call.id,
        name: call.name,
        input: call.input ?? {},
        ...(call.argumentError ? { argumentError: call.argumentError } : {}),
      })
    }
  }
  return asked
}

function sideColumnsOf(
  rounds: RecordedRound[],
  asked: AskedCall[],
  result: ChatTurnResult,
  turnMs: number,
): SideColumns {
  const tokens = usageTotals(rounds)
  const answered = rounds.filter(round => round.response)
  // Priced per round against the model that ANSWERED it, because a gateway
  // can reroute mid-turn and the invoice follows the server, not the request.
  let cost: number | null = 0
  for (const round of answered) {
    const line = costUsd(round.response!.model, round.response!.usage)
    if (line === null) cost = null
    else if (cost !== null) cost += line
  }
  return {
    roundsUsed: result.roundsUsed,
    toolCalls: asked.length,
    toolCallsRun: result.toolCalls.length,
    outsideCalls: asked.filter(call => OUTSIDE_TOOLS.has(call.name)).length,
    tokens,
    costUsd: cost,
    roundMs: rounds.map(round => round.ms),
    turnMs,
    stopReason: lastRound(rounds)?.response?.stopReason ?? 'none',
    truncated: answered.some(round => round.response!.stopReason === 'max_tokens'),
    retries: answered.filter(round => round.response!.stopReason === 'max_tokens' && !round.response!.text.trim()).length,
    answerChars: result.answer.length,
    refsAdded: result.refsAdded,
    citations: result.citations.length,
    proposals: result.toolCalls.filter(call => call.kind === 'write').length,
    gapNotes: result.toolCalls.filter(call => call.kind === 'write' && call.tool === 'create_note').length,
    servedModels: [...new Set(answered.map(round => round.response!.model))],
    endedBy: result.endedBy,
  }
}

/**
 * The stream the route would have written for this turn.
 *
 * `runChatTurn` emits `text`, `tool_call` and `proposed_action`; the route
 * adds `citations` and the terminal `done`, or the honesty line and an `error`
 * when the model could not be reached (`routes/libraryChat.ts`). Reproduced
 * here so `replay/<case>_<rep>.ndjson` is a file `cy.intercept` and
 * `src/lib/libraryChat.ts` can consume unchanged — *"the UX question gets a
 * replay, not a rerun"* (spec §D).
 */
export function replayStream(events: ChatEvent[], result: ChatTurnResult): ChatEvent[] {
  const stream = [...events]
  if (result.failure) {
    stream.push({ type: 'text', text: result.answer })
    stream.push({ type: 'error', error: result.failure.reason, reason: result.failure.code, messageId: -1 })
    return stream
  }
  if (result.citations.length) stream.push({ type: 'citations', citations: result.citations })
  stream.push({ type: 'done', chatId: -1, messageId: -1, userMessageId: -1 })
  return stream
}

export interface RunAttemptOptions {
  testCase: EvalCase
  rep: number
  /** The configured client, already resolved. Wrapped in the recorder here. */
  client: ModelClient
  /**
   * The id to ask the loop for, provider-prefixed (`coop:tinfoil/glm-5.3`),
   * bare for Anthropic — `ChatTurnOptions.model` (P16-6). Absent for a fake,
   * which answers whatever it is asked.
   */
  model?: string
  /** What the run asked for, for the served-model assertion. */
  requestedModel: string
  /** Off for the fakes, whose served model is `fake-model` by design. */
  checkServedModel: boolean
  timeoutMs?: number
  /** `--max-rounds`, overriding the route's `LIBRARY_CHAT_MAX_ROUNDS`
   *  (`ChatTurnOptions.maxRounds`, P16-15). Absent means the route's own. */
  maxRounds?: number
}

/**
 * Run one attempt and grade it.
 *
 * Returns a failure rather than throwing for the four cases that produce
 * nothing scorable. A zero on every column would say "this model cannot link
 * what it names", and the truth was that the gateway timed out.
 */
export async function runAttempt(options: RunAttemptOptions): Promise<AttemptOutcome> {
  const { testCase, rep } = options
  const { client, rounds } = recordingModelClient(options.client)
  const events: ChatEvent[] = []
  const canShowMap = testCase.situation.canShowMap
  const timeoutMs = options.timeoutMs ?? CASE_TIMEOUT_MS
  const started = Date.now()

  let result: ChatTurnResult
  try {
    const scope = await resolveScope(testCase)
    // MW-6: the eval stands in for a logged-in reader on the library chat,
    // which is the one surface whose pane may name internal layers.
    const situation = await renderSituation(casePane(testCase) ?? undefined, { internal: true })
    const turn = runChatTurn({
      chat: evalChat(),
      user: EVAL_USER,
      question: testCase.prompt,
      history: caseHistory(testCase),
      client,
      ...(options.model ? { model: options.model } : {}),
      ...(options.maxRounds !== undefined ? { maxRounds: options.maxRounds } : {}),
      canShowMap,
      situation,
      layers: await chatLayersContext(),
      workingSet: scope,
      emit: event => events.push(event),
    })
    let timer: NodeJS.Timeout | undefined
    const ceiling = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`no answer within ${Math.round(timeoutMs / 1000)}s`)), timeoutMs)
    })
    try {
      // The abandoned turn keeps running — a model call cannot be cancelled —
      // so its eventual rejection is swallowed rather than left to become an
      // unhandled rejection that takes the whole run down.
      result = await Promise.race([turn, ceiling])
    } catch (err) {
      void turn.catch(() => {})
      const timedOut = /^no answer within/.test((err as Error)?.message ?? '')
      return {
        ok: false,
        failure: {
          class: timedOut ? 'timeout' : 'thrown',
          message: (err as Error)?.message || String(err),
          ...(rounds.find(round => round.error)?.error?.code ? { code: rounds.find(round => round.error)!.error!.code } : {}),
          rounds,
        },
      }
    } finally {
      if (timer) clearTimeout(timer)
    }
  } catch (err) {
    return { ok: false, failure: { class: 'thrown', message: (err as Error)?.message || String(err), rounds } }
  }

  const turnMs = Date.now() - started

  if (result.failure) {
    // A provider timeout arrives here rather than through the ceiling below:
    // the SDK gives up first, the loop catches it, and the turn comes back
    // with a failure instead of an answer. It is still a timeout, and the
    // class says so — `model-unavailable` is for the other four (no key,
    // refused, rate-limited, budget spent, overloaded).
    return {
      ok: false,
      failure: {
        class: result.failure.code === 'timeout' ? 'timeout' : 'model-unavailable',
        message: result.failure.reason,
        code: result.failure.code,
        rounds,
      },
    }
  }

  // LiteLLM can reroute, and a score served by a model we did not ask for is
  // the worst kind of silent (spec §B). A prefix match, not equality: the
  // Anthropic API answers a dated id for an alias, and that is the same model.
  if (options.checkServedModel) {
    const served = [...new Set(rounds.filter(r => r.response).map(r => r.response!.model))]
    const wrong = served.filter(model => model !== options.requestedModel && !model.startsWith(options.requestedModel))
    if (wrong.length) {
      return {
        ok: false,
        failure: {
          class: 'served-model',
          message: `asked for ${options.requestedModel}, served by ${wrong.join(', ')}`,
          rounds,
        },
      }
    }
  }

  const asked = askedOf(rounds)
  const attempt: Attempt = {
    prompt: testCase.prompt,
    events,
    rounds,
    answer: result.answer,
    // P16-26: the two columns that grade the MODEL read this one.
    answerRaw: result.answerRaw,
    proposals: events
      .filter((event): event is Extract<ChatEvent, { type: 'proposed_action' }> => event.type === 'proposed_action')
      .map(event => event.action as ChatToolCall),
    asked,
    refusals: refusalsOf(result.toolResults, asked),
    allowedTools: chatTools({ map: canShowMap }).map(tool => tool.name),
  }

  const label = testCase.expect.presence
  const entity = testCase.expect.entity
  return {
    ok: true,
    record: {
      caseId: testCase.id,
      rep,
      tags: testCase.tags,
      grades: gradeAttempt(testCase, attempt),
      side: sideColumnsOf(rounds, asked, result, turnMs),
      ...(label && entity ? { presence: { label, entity, claim: presenceClaim(result.answer, entity) } } : {}),
      attempt,
      rounds,
      result,
      replay: replayStream(events, result),
    },
  }
}
