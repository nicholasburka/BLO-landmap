import Anthropic from '@anthropic-ai/sdk'

import type {
  ModelClient,
  ModelMessage,
  ModelRequest,
  ModelResponse,
  ModelStopReason,
  ModelToolCall,
  ModelUsage,
} from '../modelClient.js'

/**
 * `ModelClient` over the Anthropic SDK (P16-1).
 *
 * The first adapter, and its whole job is to change nothing: everything the
 * rest of the server used to know about Anthropic's wire shape is in this
 * file and in `providers/anthropic.test.ts`, and nowhere else. The block
 * kinds, the `stop_reason` vocabulary, the `usage` field names and the rule
 * that every tool result travels in ONE user message are all here.
 *
 * The SDK instance is injected, so a test never constructs one and a suite
 * that wants the mapping gets it over a plain object.
 */

export const ANTHROPIC_PROVIDER = 'anthropic'

export function createAnthropicModelClient(sdk: Anthropic): ModelClient {
  return {
    async complete(request: ModelRequest): Promise<ModelResponse> {
      const message = await sdk.messages.create(toCreateParams(request))
      return fromMessage(message, request.model)
    },
  }
}

let defaultClient: ModelClient | null = null

/**
 * The configured client, built lazily (not at import) and never cached when
 * it throws, so a server with no API key answers "unavailable" instead of
 * failing to boot.
 */
export function anthropicModelClient(): ModelClient {
  if (!defaultClient) defaultClient = createAnthropicModelClient(new Anthropic())
  return defaultClient
}

/** For tests, which share one process. */
export function resetAnthropicModelClient(): void {
  defaultClient = null
}

// --- Our request → theirs ------------------------------------------------------

function toCreateParams(request: ModelRequest): Anthropic.Messages.MessageCreateParamsNonStreaming {
  return {
    model: request.model,
    max_tokens: request.maxTokens,
    ...(request.system ? { system: request.system } : {}),
    messages: request.messages.map(toMessageParam),
    // Absent rather than empty: an empty tool table is not the same request as
    // no tool table, and the last round of a loop withdraws them entirely.
    ...(request.tools ? { tools: request.tools.map(tool => ({
      name: tool.name,
      description: tool.description,
      input_schema: tool.inputSchema as Anthropic.Messages.Tool['input_schema'],
    })) } : {}),
  }
}

function toMessageParam(message: ModelMessage): Anthropic.Messages.MessageParam {
  if (message.role === 'user') return { role: 'user', content: message.text }
  if (message.role === 'assistant') {
    const content: Anthropic.Messages.ContentBlockParam[] = []
    // The deliberation is NOT replayed: Anthropic only accepts a thinking
    // block back with the signature it issued, and we do not ask for one.
    if (message.text) content.push({ type: 'text', text: message.text })
    for (const call of message.toolCalls ?? []) {
      content.push({ type: 'tool_use', id: call.id, name: call.name, input: call.input })
    }
    return { role: 'assistant', content }
  }
  // Every result of a round in ONE user message, on purpose: Anthropic
  // requires the answers to parallel tool calls to arrive together.
  return {
    role: 'user',
    content: message.results.map(result => ({
      type: 'tool_result' as const,
      tool_use_id: result.toolCallId,
      content: result.content,
      ...(result.isError ? { is_error: true } : {}),
    })),
  }
}

// --- Their answer → ours -------------------------------------------------------

/**
 * Their five reasons plus whatever they add next, in our five.
 *
 * Typed as a bare string because the wire outruns the SDK: `refusal` is a
 * value the API returns and the pinned 0.39 types do not list, and narrowing
 * against their union would make it unreachable here.
 */
function toStopReason(stop: string | null | undefined): ModelStopReason {
  if (stop === 'end_turn') return 'end'
  if (stop === 'tool_use') return 'tool_use'
  if (stop === 'max_tokens') return 'max_tokens'
  if (stop === 'refusal') return 'refusal'
  return 'other'
}

/**
 * The answer, read once.
 *
 * `requested` is the fallback for `model` so the response always names a
 * model even when a stub answers without one.
 */
function fromMessage(message: Anthropic.Messages.Message, requested: string): ModelResponse {
  const blocks = message.content ?? []
  const text = blocks
    .filter((block): block is Anthropic.Messages.TextBlock => block.type === 'text')
    .map(block => block.text)
    .join('\n')
  const toolCalls: ModelToolCall[] = blocks
    .filter((block): block is Anthropic.Messages.ToolUseBlock => block.type === 'tool_use')
    .map(block => ({ id: block.id, name: block.name, input: (block.input ?? {}) as Record<string, unknown> }))
  const reasoning = blocks
    .filter((block): block is Anthropic.Messages.ThinkingBlock => block.type === 'thinking')
    .map(block => block.thinking)
    .join('\n')
  const usage: ModelUsage = {
    input: message.usage?.input_tokens ?? 0,
    output: message.usage?.output_tokens ?? 0,
    ...(message.usage?.cache_read_input_tokens ? { cacheRead: message.usage.cache_read_input_tokens } : {}),
  }
  return {
    text,
    toolCalls,
    ...(reasoning ? { reasoning } : {}),
    stopReason: toStopReason(message.stop_reason),
    usage,
    model: message.model || requested,
    provider: ANTHROPIC_PROVIDER,
  }
}
