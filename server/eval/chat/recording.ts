import './evalEnv.js'

import { failureOf, type AssistantFailureCode } from '../../src/services/assistantCall.js'
import type {
  ModelClient,
  ModelMessage,
  ModelRequest,
  ModelResponse,
  ModelStopReason,
  ModelToolCall,
  ModelUsage,
} from '../../src/services/modelClient.js'

/**
 * A `ModelClient` that remembers every round (P16-10).
 *
 * `eval/inspect` wraps the real client to see usage and latency for ONE call.
 * A chat turn is up to six, and the interesting failures live in the
 * difference between them: a round that spent its whole cap thinking, a round
 * that named a tool that does not exist, the round where the gateway served a
 * different model than we asked for. So this records the request as well as
 * the response, round by round, and the trace file it feeds is what makes a
 * surprising score explainable without re-running it.
 *
 * Nothing here judges. `graders.ts` reads these rounds; this file only writes
 * them down.
 */

export interface RecordedRequest {
  /** What the loop asked to be answered by — not necessarily what answered. */
  model: string
  maxTokens: number
  /** `null` is the loop's last round, which withdraws the tools so the turn
   *  has to end in prose. */
  toolCount: number | null
  /**
   * The conversation AS IT WAS when this round was sent.
   *
   * Deep-copied, because the loop grows one `messages` array across its
   * rounds: a reference would record every round's last state and a trace
   * asking "what did round two send?" would be shown what round six sent.
   * `fakeModelClient` makes the same copy for the same reason.
   */
  messages: ModelMessage[]
}

export interface RecordedResponse {
  text: string
  toolCalls: ModelToolCall[]
  reasoning?: string
  stopReason: ModelStopReason
  usage: ModelUsage
  /** The model that ANSWERED. A gateway can reroute. */
  model: string
  provider: string
}

export interface RecordedRound {
  /** 1-based, as the console log numbers them. */
  index: number
  request: RecordedRequest
  /** Absent when the call threw. */
  response?: RecordedResponse
  /** The thrown error, classified the way production classifies it. */
  error?: { message: string; reason: string; code: AssistantFailureCode }
  ms: number
}

export interface RecordingModelClient {
  client: ModelClient
  rounds: RecordedRound[]
}

/** Deep enough for messages and tool calls, which are JSON all the way down. */
function copy<T>(value: T): T {
  return structuredClone(value)
}

export function recordingModelClient(inner: ModelClient): RecordingModelClient {
  const rounds: RecordedRound[] = []
  const client: ModelClient = {
    async complete(request: ModelRequest): Promise<ModelResponse> {
      const index = rounds.length + 1
      const recorded: RecordedRound = {
        index,
        request: {
          model: request.model,
          maxTokens: request.maxTokens,
          toolCount: request.tools ? request.tools.length : null,
          messages: copy(request.messages),
        },
        ms: 0,
      }
      rounds.push(recorded)
      const started = Date.now()
      try {
        const response = await inner.complete(request)
        recorded.ms = Date.now() - started
        recorded.response = {
          text: response.text,
          toolCalls: copy(response.toolCalls),
          ...(response.reasoning ? { reasoning: response.reasoning } : {}),
          stopReason: response.stopReason,
          usage: { ...response.usage },
          model: response.model,
          provider: response.provider,
        }
        return response
      } catch (err) {
        recorded.ms = Date.now() - started
        const failure = failureOf(err)
        recorded.error = { message: (err as Error)?.message || String(err), ...failure }
        // Rethrown untouched: the loop's own `failureOf` must see exactly what
        // production sees, or the harness would measure its own wrapper.
        throw err
      }
    },
  }
  return { client, rounds }
}

/** The round that answered last, which is the one whose `stopReason` says how
 *  the turn ended. */
export function lastRound(rounds: RecordedRound[]): RecordedRound | undefined {
  for (let i = rounds.length - 1; i >= 0; i--) if (rounds[i].response) return rounds[i]
  return undefined
}

/** Tokens over the whole turn, each field summed across the rounds. */
export function usageTotals(rounds: RecordedRound[]): Required<ModelUsage> {
  const total = { input: 0, output: 0, cacheRead: 0, reasoning: 0 }
  for (const round of rounds) {
    if (!round.response) continue
    total.input += round.response.usage.input
    total.output += round.response.usage.output
    total.cacheRead += round.response.usage.cacheRead ?? 0
    total.reasoning += round.response.usage.reasoning ?? 0
  }
  return total
}
