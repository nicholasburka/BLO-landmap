import type {
  ModelClient,
  ModelRequest,
  ModelResponse,
  ModelToolResult,
  ModelUsage,
} from '../services/modelClient.js'

/**
 * A scripted model, for every suite that needs one (P16-1).
 *
 * Six suites each used to hand-roll their own Anthropic stub — a `vi.fn()`
 * returning an object cast through `unknown` to `Message`, with the SDK's
 * field names spelled out by hand in six places. They are this file instead.
 * The builders are provider-neutral: a suite scripts *what the model did*,
 * never what a particular API's JSON looks like.
 *
 * Turns are answered in order. Anything past the script gets `FALLBACK_TEXT`,
 * so a loop that runs away still ends and the test fails on an assertion
 * rather than on a timeout.
 */

export const FAKE_MODEL = 'fake-model'
export const FAKE_PROVIDER = 'fake'
export const FALLBACK_TEXT = 'Fallback answer.'

const DEFAULT_TEXT_USAGE: ModelUsage = { input: 100, output: 20 }
const DEFAULT_TOOL_USAGE: ModelUsage = { input: 200, output: 30 }

let turnId = 0

function turn(fields: Partial<ModelResponse>): ModelResponse {
  return {
    text: '',
    toolCalls: [],
    stopReason: 'end',
    usage: DEFAULT_TEXT_USAGE,
    model: FAKE_MODEL,
    provider: FAKE_PROVIDER,
    ...fields,
  }
}

/** A plain answer. The usage is overridable because the budget tests assert
 *  on what a call was billed. */
export function textTurn(text: string, usage: ModelUsage = DEFAULT_TEXT_USAGE): ModelResponse {
  return turn({ text, stopReason: 'end', usage })
}

/** A round that asked for one tool. */
export function toolTurn(name: string, input: Record<string, unknown>, id = `t${++turnId}`): ModelResponse {
  return turn({ toolCalls: [{ id, name, input }], stopReason: 'tool_use', usage: DEFAULT_TOOL_USAGE })
}

/**
 * A round that said something AND asked for a tool in the same message.
 *
 * Claude does this, and P16-0 measured DeepSeek doing it too — *"I'll look
 * that up for you."* beside the call (spec, P16-0 finding 2). A loop that
 * reads only one of the two either loses a sentence of the answer or stops
 * mid-research, so both loops are tested against this shape.
 */
export function textAndToolTurn(
  text: string,
  name: string,
  input: Record<string, unknown>,
  id = `t${++turnId}`,
): ModelResponse {
  return turn({ text, toolCalls: [{ id, name, input }], stopReason: 'tool_use', usage: DEFAULT_TOOL_USAGE })
}

/**
 * A round whose tool arguments did not parse (P16-5).
 *
 * An OpenAI-compatible gateway carries arguments as a JSON *string*, so a
 * truncated or malformed one arrives as `argumentError` with an empty
 * `input` — a shape Anthropic's API cannot produce. Both loops must refuse
 * the call on the marker alone: a tool with no required fields would
 * otherwise pass zod with `{}` and run with its defaults.
 */
export function badArgumentsTurn(
  name: string,
  argumentError: string,
  id = `t${++turnId}`,
): ModelResponse {
  return turn({
    toolCalls: [{ id, name, input: {}, argumentError }],
    stopReason: 'tool_use',
    usage: DEFAULT_TOOL_USAGE,
  })
}

/**
 * A round that spent its whole output cap on its deliberation: no text, no
 * tool call, `stopReason: 'max_tokens'`. P13-5's failure, verbatim — and the
 * one a caller must read as "raise the cap", not as a transport error.
 */
export function outOfRoomTurn(): ModelResponse {
  return turn({ reasoning: 'a long deliberation', stopReason: 'max_tokens', usage: { input: 30_000, output: 1_500 } })
}

export interface FakeModelClient {
  client: ModelClient
  /** Every request the code under test sent, in order. */
  calls: ModelRequest[]
}

/**
 * One request, as it was AT THE MOMENT IT WAS SENT.
 *
 * A loop grows one `messages` array across its rounds, so recording the
 * request by reference records every round's last state and a suite asking
 * "what did round two send?" is quietly told what round six sent. The array
 * is copied; the messages in it are never mutated by a caller.
 */
function record(calls: ModelRequest[], request: ModelRequest): void {
  calls.push({ ...request, messages: [...request.messages] })
}

/** The scripted model: these turns, in order, then `FALLBACK_TEXT` forever. */
export function fakeModelClient(...turns: ModelResponse[]): FakeModelClient {
  const calls: ModelRequest[] = []
  const scripted = [...turns]
  const client: ModelClient = {
    async complete(request: ModelRequest): Promise<ModelResponse> {
      record(calls, request)
      return scripted.shift() ?? textTurn(FALLBACK_TEXT)
    },
  }
  return { client, calls }
}

/**
 * A model that answers every call the same way.
 *
 * For the suites that drive a QUEUE — fifty dropped files, one annotation
 * each — where a script of N turns would say nothing a single turn does not.
 */
export function alwaysModelClient(response: ModelResponse): FakeModelClient {
  const calls: ModelRequest[] = []
  const client: ModelClient = {
    async complete(request: ModelRequest): Promise<ModelResponse> {
      record(calls, request)
      return response
    },
  }
  return { client, calls }
}

/** A model that cannot be reached. The error is thrown as the SDK throws it,
 *  so `failureOf` classifies it exactly as it would in production. */
export function rejectingModelClient(error: unknown): FakeModelClient {
  const calls: ModelRequest[] = []
  const client: ModelClient = {
    async complete(request: ModelRequest): Promise<ModelResponse> {
      record(calls, request)
      throw error
    },
  }
  return { client, calls }
}

/** The text of a request's first user turn — what a single-shot pass sent, and
 *  what a suite asserting on the prompt is reaching for. */
export function userTextOf(request: ModelRequest): string {
  const first = request.messages.find(message => message.role === 'user')
  return first?.role === 'user' ? first.text : ''
}

/** What a loop answered the last round's tool calls with. One message holds
 *  every result on purpose, so a suite that reaches for "the results" gets
 *  them all or the assertion is wrong. */
export function toolResultsOf(request: ModelRequest): ModelToolResult[] {
  for (let i = request.messages.length - 1; i >= 0; i--) {
    const message = request.messages[i]
    if (message.role === 'tool_results') return message.results
  }
  return []
}
