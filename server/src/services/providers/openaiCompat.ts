import OpenAI from 'openai'
import type {
  ChatCompletion,
  ChatCompletionAssistantMessageParam,
  ChatCompletionCreateParamsNonStreaming,
  ChatCompletionFunctionTool,
  ChatCompletionMessageParam,
  ChatCompletionMessageToolCall,
} from 'openai/resources/chat/completions'

import type {
  ModelClient,
  ModelMessage,
  ModelRequest,
  ModelResponse,
  ModelStopReason,
  ModelToolCall,
  ModelUsage,
  ToolDefinition,
} from '../modelClient.js'

/**
 * `ModelClient` over any OpenAI-compatible `/v1/chat/completions` (P16-5).
 *
 * The second adapter, and the one that earns the seam: everything an
 * OpenAI-compatible gateway does differently from Anthropic is in this file
 * and in `openaiCompat.test.ts`, and the loop never learns that providers
 * disagree. The divergences, all of them:
 *
 *   - the system prompt is a leading `role:'system'` MESSAGE, not a parameter;
 *   - tool arguments travel as a JSON **string**, which means they can arrive
 *     truncated — a failure mode Anthropic's API cannot produce;
 *   - every tool result is its own `role:'tool'` message, where Anthropic
 *     wants them all in one;
 *   - there is no `is_error` flag on a tool result at all;
 *   - `finish_reason` has its own five words;
 *   - reasoning arrives on `message.reasoning_content`, or — the co-op's
 *     client guide documents the leak — inline as a `<think>` span in the
 *     answer, and either way it is kept off `text`;
 *   - `usage` names its fields differently and its `_details` objects are
 *     present, partial or missing depending on the model.
 *
 * Every one of those is a MEASURED shape, not a guess: see
 * `specs/phase16-spec-inference-coop.md`, "## P16-0 findings", which probed
 * all four co-op models on 2026-11-27. The one inference left in the phase —
 * what a monthly budget pause looks like on the wire — is classified in
 * `assistantCall.failureReason` with a comment saying so.
 */

/** Long enough for a reasoning model's first token, short enough that a
 *  wedged gateway does not hold a reader's turn open (P16-0 saw first tokens
 *  inside ten seconds on all four models). */
const REQUEST_TIMEOUT_MS = 60_000

/** Enough of an unreadable argument string to recognise it in a log, without
 *  pasting a whole truncated document into an error. */
const ARGUMENT_SNIPPET_CHARS = 200

/**
 * A leading `<think>…</think>` span, terminated or not.
 *
 * Anchored at the start on purpose: a model that leaks its deliberation leaks
 * it FIRST, and prose about the tag ("`<think>` is how some models leak
 * reasoning") is prose. Unterminated matters because the leak and the output
 * cap arrive together — the span is cut off mid-thought, and what is left is
 * all thinking and no answer.
 */
const LEADING_THINK_SPAN = /^\s*<think>([\s\S]*?)(?:<\/think>|$)/i

export interface OpenAICompatConfig {
  /** The gateway's base, including `/v1`. */
  baseURL: string
  apiKey: string
  /** The name stamped on every response — `'inference-coop'` for the co-op.
   *  There is no default: a response that cannot say who served it is the
   *  thing `provider` exists to prevent. */
  provider: string
  /** Tests inject a fake. Only `chat.completions.create` is ever called. */
  client?: OpenAI
}

export function createOpenAICompatModelClient(config: OpenAICompatConfig): ModelClient {
  // Built on first use, not here: a route configured with a key that turns
  // out to be missing should answer "unavailable" rather than fail to boot.
  let client = config.client ?? null
  return {
    async complete(request: ModelRequest): Promise<ModelResponse> {
      client ??= new OpenAI({ baseURL: config.baseURL, apiKey: config.apiKey, timeout: REQUEST_TIMEOUT_MS })
      // Thrown as the SDK threw it, status and body intact, so
      // `assistantCall.failureOf` classifies a gateway failure with the same
      // reading it gives Anthropic's.
      const completion = await client.chat.completions.create(toCreateParams(request))
      return fromCompletion(completion, request.model, config.provider)
    },
  }
}

// --- Our request → theirs ------------------------------------------------------

function toCreateParams(request: ModelRequest): ChatCompletionCreateParamsNonStreaming {
  const messages: ChatCompletionMessageParam[] = []
  if (request.system) messages.push({ role: 'system', content: request.system })
  for (const message of request.messages) messages.push(...toMessageParams(message))
  return {
    model: request.model,
    max_tokens: request.maxTokens,
    messages,
    // Absent rather than empty: an empty tool table is not the same request
    // as no tool table, and the last round of a loop withdraws them entirely.
    ...(request.tools ? { tools: request.tools.map(toFunctionTool) } : {}),
    // `stream: true` would go here — the SDK does it and the gateway does it
    // (P16-0 watched tool-call arguments arrive chunked by index), but the
    // loop has nowhere to put a delta yet, so this phase does not ask.
  }
}

function toFunctionTool(tool: ToolDefinition): ChatCompletionFunctionTool {
  return {
    type: 'function',
    function: { name: tool.name, description: tool.description, parameters: tool.inputSchema },
  }
}

/**
 * One of our turns as one or more of theirs.
 *
 * A `tool_results` turn is the reason this returns a LIST: our single logical
 * turn is N messages here, one per result, in the order the calls were made.
 */
function toMessageParams(message: ModelMessage): ChatCompletionMessageParam[] {
  if (message.role === 'user') return [{ role: 'user', content: message.text }]
  if (message.role === 'assistant') {
    // The deliberation is NOT replayed: no gateway accepts `reasoning_content`
    // on the way in, and a model handed its own thinking as prose starts
    // answering it instead of the reader.
    const assistant: ChatCompletionAssistantMessageParam = { role: 'assistant', content: message.text ?? null }
    if (message.toolCalls?.length) {
      assistant.tool_calls = message.toolCalls.map(call => ({
        id: call.id,
        type: 'function' as const,
        function: { name: call.name, arguments: JSON.stringify(call.input) },
      }))
    }
    return [assistant]
  }
  // One message per result, each naming the call it answers. There is no
  // error flag on this wire — `isError` is carried by the words in `content`,
  // which the loop already writes for a model to read.
  return message.results.map(result => ({ role: 'tool', tool_call_id: result.toolCallId, content: result.content }))
}

// --- Their answer → ours -------------------------------------------------------

/** Their five words in our five. `function_call` is the deprecated shape we
 *  never ask for, so it is as unexpected as anything they add next. */
function toStopReason(finish: string | null | undefined): ModelStopReason {
  if (finish === 'tool_calls') return 'tool_use'
  if (finish === 'stop') return 'end'
  if (finish === 'length') return 'max_tokens'
  if (finish === 'content_filter') return 'refusal'
  return 'other'
}

/** The answer with a leaked `<think>` span taken out of it, trimmed — the
 *  strip leaves the newlines the model put around its thinking, and a model
 *  that calls a tool mid-sentence leaves its own (P16-0 watched DeepSeek
 *  return `"I'll look that up for you.\n\n"`). */
function splitThinkSpan(content: string): { text: string; thought: string } {
  const match = LEADING_THINK_SPAN.exec(content)
  if (!match) return { text: content.trim(), thought: '' }
  return { text: content.slice(match[0].length).trim(), thought: (match[1] ?? '').trim() }
}

/**
 * One tool call, with its arguments read.
 *
 * A malformed argument string KEEPS the call: dropping it would leave the
 * model's turn looking like prose and the reader with nothing, while an empty
 * `input` fails the caller's zod check, comes back as `is_error`, and gives
 * the model the one thing that helps — another go at the arguments.
 */
function toToolCall(call: ChatCompletionMessageToolCall): ModelToolCall {
  if (call.type !== 'function') {
    // We offer `type: 'function'` and nothing else, so this is a gateway
    // answering a question we did not ask. Kept with the name it used, which
    // is what lets the loop tell the model that tool does not exist.
    return { id: call.id, name: call.custom.name, input: {}, argumentError: 'this was a custom tool call, which we never offer' }
  }
  const raw = call.function.arguments ?? ''
  // Ids are opaque and come in at least two styles (`chatcmpl-tool-…` from
  // Tinfoil, `iA0KnF49d` from Mistral). Never parsed, only carried.
  const identity = { id: call.id, name: call.function.name }
  let parsed: unknown
  try {
    // A no-argument call arrives as `""` as often as `"{}"`.
    parsed = raw.trim() ? JSON.parse(raw) : {}
  } catch (err) {
    return { ...identity, input: {}, argumentError: `the arguments were not readable JSON (${(err as Error).message}): ${snippet(raw)}` }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ...identity, input: {}, argumentError: `the arguments were not an object: ${snippet(raw)}` }
  }
  return { ...identity, input: parsed as Record<string, unknown> }
}

function snippet(raw: string): string {
  return raw.length > ARGUMENT_SNIPPET_CHARS ? `${raw.slice(0, ARGUMENT_SNIPPET_CHARS)}…` : raw
}

/** `reasoning_content` is not in the SDK's types — it is the field three of
 *  the four co-op models actually send (P16-0), so it is read by name. */
function reasoningContentOf(message: unknown): string {
  const raw = (message as { reasoning_content?: unknown } | undefined)?.reasoning_content
  return typeof raw === 'string' ? raw.trim() : ''
}

/**
 * The answer, read once.
 *
 * `requested` is the fallback for `model` so the response always names a
 * model even when a stub answers without one. A served model that is NOT the
 * one asked for is reported, never corrected and never thrown on: the caller
 * compares (P16-6), because a gateway may legitimately resolve an alias.
 */
function fromCompletion(completion: ChatCompletion, requested: string, provider: string): ModelResponse {
  const choice = completion.choices?.[0]
  const message = choice?.message
  const { text, thought } = splitThinkSpan(message?.content ?? '')
  const reasoning = [reasoningContentOf(message), thought].filter(Boolean).join('\n')
  const toolCalls = (message?.tool_calls ?? []).map(toToolCall)
  const usage: ModelUsage = {
    input: completion.usage?.prompt_tokens ?? 0,
    output: completion.usage?.completion_tokens ?? 0,
    // Each only when the model reports it, and a zero is not a report:
    // Mistral sends `reasoning_tokens: 0` and GPT-OSS sends no `_details`
    // object at all.
    ...(completion.usage?.prompt_tokens_details?.cached_tokens
      ? { cacheRead: completion.usage.prompt_tokens_details.cached_tokens }
      : {}),
    ...(completion.usage?.completion_tokens_details?.reasoning_tokens
      ? { reasoning: completion.usage.completion_tokens_details.reasoning_tokens }
      : {}),
  }
  return {
    text,
    toolCalls,
    ...(reasoning ? { reasoning } : {}),
    stopReason: toStopReason(choice?.finish_reason),
    usage,
    model: completion.model || requested,
    provider,
  }
}
