/**
 * One model call, in our own words (P16-1).
 *
 * Until this file existed the only abstraction over the model was
 * `AnthropicLike` — three lines whose parameter and return types were
 * Anthropic's own. That is a test seam, not a provider seam: every caller
 * read `content[].type`, branched on the string values of `stop_reason` and
 * counted `usage.input_tokens`, so "ask a different model" meant editing
 * twenty-one type sites.
 *
 * These types are what the app asks for and what it reads back. An adapter
 * per provider translates them — `providers/anthropic.ts` is the first, and
 * it is a pure mapping with no opinions of its own. Nothing here imports an
 * SDK, and nothing here is allowed to: the moment a provider's shape leaks
 * into this file, the seam is gone again.
 */

/** A tool the model asked us to run. `input` is unvalidated: it is whatever
 *  the model wrote, and every caller runs it through zod before acting. */
export interface ModelToolCall {
  id: string
  name: string
  input: Record<string, unknown>
  /**
   * The arguments arrived unreadable, and `input` is empty (P16-5).
   *
   * An OpenAI-compatible gateway carries arguments as a JSON *string*, so a
   * truncated or malformed one is a shape Anthropic's API cannot produce. The
   * call is KEPT rather than dropped: the caller's zod check refuses `{}`, the
   * model is told its arguments were refused, and it gets to write them again
   * — which is the same path a well-formed call with a wrong field takes.
   */
  argumentError?: string
}

/** What running one of those produced. `toolCallId` is the `ModelToolCall.id`
 *  it answers — named in full because a bare `id` next to a tool's own name
 *  reads as the tool's id, which it is not. */
export interface ModelToolResult {
  toolCallId: string
  content: string
  /** The call failed or its arguments were refused. The model is told so and
   *  gets to try again; this is not an exception. */
  isError?: boolean
}

/**
 * One turn of the conversation.
 *
 * `tool_results` is a role of its own rather than a kind of user message
 * because providers disagree about how to carry them — Anthropic wants every
 * result in ONE user message, an OpenAI-compatible gateway wants one
 * `role:'tool'` message each. Keeping them a single logical turn means that
 * disagreement lives in the adapters and nowhere else.
 */
export type ModelMessage =
  | { role: 'user'; text: string }
  | { role: 'assistant'; text?: string; toolCalls?: ModelToolCall[]; reasoning?: string }
  | { role: 'tool_results'; results: ModelToolResult[] }

/** A tool as the model is shown it: a name, a sentence and JSON Schema. */
export interface ToolDefinition {
  name: string
  description: string
  inputSchema: Record<string, unknown>
}

export interface ModelRequest {
  model: string
  system?: string
  messages: ModelMessage[]
  /** Absent means "no tools this round", which is how the last round of a
   *  loop withdraws them. */
  tools?: ToolDefinition[]
  maxTokens: number
}

/**
 * Why the model stopped, in five cases we can act on.
 *
 * `max_tokens` is the one that matters most: the answer is a TRUNCATED
 * document, so a JSON parse failure downstream is a cap problem and not a
 * model that ignored the schema. Everything a provider says that is none of
 * these is `other` — a caller that branches on a provider's own vocabulary is
 * the thing this enum exists to stop.
 */
export type ModelStopReason = 'end' | 'tool_use' | 'max_tokens' | 'refusal' | 'other'

/** What the call cost, in tokens. `cacheRead` is the part of the input a
 *  provider served from its prompt cache — nothing reads it yet (P16-4). */
export interface ModelUsage {
  input: number
  output: number
  cacheRead?: number
  /**
   * The part of `output` the model spent thinking before it wrote anything.
   *
   * Open models bill their deliberation inside the output cap, so an answer
   * that stopped at `max_tokens` with nothing in it is explained by this
   * number and not by the prompt — P16-0 watched two of the four co-op models
   * spend a whole 300-token cap on reasoning and return empty text. Absent
   * when the provider does not report it, which is most of them.
   */
  reasoning?: number
}

export interface ModelResponse {
  /** The answer's text blocks, joined. Callers trim it. */
  text: string
  toolCalls: ModelToolCall[]
  /** Open models often return their deliberation; Claude does not. Captured
   *  here, shown to nobody (spec §E). */
  reasoning?: string
  stopReason: ModelStopReason
  usage: ModelUsage
  /** The model that ANSWERED, which is not always the one that was asked for:
   *  a gateway can reroute, and a score served by a different model than we
   *  think is the worst kind of silent. */
  model: string
  provider: string
  /**
   * The primary provider could not answer and this came from the fallback
   * (P16-6).
   *
   * Set by `modelConfig.withFallback` and by nobody else — an adapter has no
   * idea it is somebody's second choice. Absent means "the route's own
   * provider answered", which is every response on a server with no
   * `MODEL_FALLBACK`.
   */
  fellBack?: boolean
}

export interface ModelClient {
  complete(request: ModelRequest): Promise<ModelResponse>
}
