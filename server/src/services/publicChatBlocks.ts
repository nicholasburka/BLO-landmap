import type {
  ModelMessage,
  ModelResponse,
  ModelStopReason,
  ModelToolCall,
  ModelToolResult,
} from './modelClient.js'

/**
 * The public map's chat contract (P16-3) — the server's half.
 *
 * `POST /api/chat` returned the raw Anthropic SDK message and accepted
 * `Anthropic.Messages.MessageParam[]` back. That made the public map's wire
 * format an SDK type rather than ours, so no other provider could serve it
 * without the server translating INTO Anthropic's shape on the way out.
 *
 * These types are the client's `src/lib/publicChat.ts`, copied rather than
 * imported: `server/tsconfig.json` sets `rootDir: "./src"` and excludes
 * anything outside it, so a server file cannot import from the project's
 * `src/` (checked — the only two precedents for a server test reading the
 * client's TypeScript, `dataDates.test.ts` and `provenance.test.ts`, do it
 * with `readFileSync` and assert on the text, not a real import; there is no
 * precedent for sharing a type across the two `tsconfig` roots). The
 * duplication is the twin this ticket calls for, not a workaround for one.
 *
 * The two pure functions below are the only new code this file needs:
 * `chatHaiku` already has a `ModelClient` to call once it has `ModelMessage`s
 * to send, and a `PublicChatResponse` to hand back once it has read what the
 * model answered.
 */

export interface PublicChatTextBlock {
  type: 'text'
  text: string
}

export interface PublicChatToolUseBlock {
  type: 'tool_use'
  id: string
  name: string
  input: Record<string, unknown>
}

export interface PublicChatToolResultBlock {
  type: 'tool_result'
  tool_use_id: string
  content: string
  is_error?: boolean
}

export type PublicChatBlock = PublicChatTextBlock | PublicChatToolUseBlock | PublicChatToolResultBlock

export interface PublicChatMessage {
  role: 'user' | 'assistant'
  content: PublicChatBlock[] | string
}

/** See `src/lib/publicChat.ts` for why `'end_turn'` keeps Anthropic's
 *  spelling rather than `ModelStopReason`'s `'end'`. */
export type PublicChatStopReason = 'end_turn' | 'tool_use' | 'max_tokens' | 'refusal' | 'other'

export interface PublicChatResponse {
  message: {
    content: PublicChatBlock[]
    stop_reason: PublicChatStopReason
  }
  stopReason: PublicChatStopReason
}

/** `ModelStopReason`'s `'end'` becomes the wire's `'end_turn'`; every other
 *  reason is already spelled the same in both vocabularies. */
function toPublicStopReason(reason: ModelStopReason): PublicChatStopReason {
  return reason === 'end' ? 'end_turn' : reason
}

/**
 * What the model answered, as the public map's wire shape.
 *
 * Text first, then tool calls — the same order `providers/anthropic.ts`
 * writes an assistant turn back in, and the order does not matter to
 * `useChat.ts` either way: it reads the two kinds of block by filtering,
 * never by position.
 */
export function modelResponseToPublicMessage(response: ModelResponse): PublicChatResponse {
  const content: PublicChatBlock[] = []
  if (response.text) content.push({ type: 'text', text: response.text })
  for (const call of response.toolCalls) {
    content.push({ type: 'tool_use', id: call.id, name: call.name, input: call.input })
  }
  const stopReason = toPublicStopReason(response.stopReason)
  return { message: { content, stop_reason: stopReason }, stopReason }
}

/** A posted message's blocks, split by the one thing a `tool_use` block
 *  does not carry a result for and a `text` block does not need: whether it
 *  answers a tool call. */
function blocksOf(message: PublicChatMessage): PublicChatBlock[] {
  return typeof message.content === 'string' ? [] : message.content
}

/**
 * One posted message, read as the model will be asked to read it.
 *
 * The browser posts its whole thread back on every call (`useChat.ts` keeps
 * no server-side state), in exactly two shapes: a user turn is either plain
 * text or a round's worth of `tool_result` blocks, and an assistant turn is
 * its own earlier text and `tool_use` blocks, echoed back so the model has
 * them in context. Nothing else reaches here — `routes/chat.ts`'s whitelist
 * validator already refused anything else before this function is called.
 */
function toModelMessage(message: PublicChatMessage): ModelMessage {
  if (typeof message.content === 'string') {
    return message.role === 'assistant'
      ? { role: 'assistant', text: message.content }
      : { role: 'user', text: message.content }
  }

  if (message.role === 'user') {
    const results: ModelToolResult[] = blocksOf(message)
      .filter((block): block is PublicChatToolResultBlock => block.type === 'tool_result')
      .map(block => ({
        toolCallId: block.tool_use_id,
        content: block.content,
        ...(block.is_error ? { isError: true } : {}),
      }))
    return { role: 'tool_results', results }
  }

  const blocks = blocksOf(message)
  const text = blocks
    .filter((block): block is PublicChatTextBlock => block.type === 'text')
    .map(block => block.text)
    .join('\n')
  const toolCalls: ModelToolCall[] = blocks
    .filter((block): block is PublicChatToolUseBlock => block.type === 'tool_use')
    .map(block => ({ id: block.id, name: block.name, input: block.input }))
  return {
    role: 'assistant',
    ...(text ? { text } : {}),
    ...(toolCalls.length ? { toolCalls } : {}),
  }
}

/** The posted history, as `ModelClient.complete` wants it. */
export function publicHistoryToModelMessages(history: PublicChatMessage[]): ModelMessage[] {
  return history.map(toModelMessage)
}
