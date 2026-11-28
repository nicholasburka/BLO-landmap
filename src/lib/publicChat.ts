/**
 * The public map's chat contract (P16-3) — `POST /api/chat`.
 *
 * Before this file, `useChat.ts` typed this wire as Anthropic's own content
 * blocks, and so did the server (`Anthropic.Messages.MessageParam[]`,
 * `routes/chat.ts:75`). That made a second model provider impossible without
 * either the server translating INTO an SDK shape it no longer used
 * internally, or the route and the browser changing in lockstep.
 *
 * The shape itself does not change — it is `text | tool_use | tool_result`
 * blocks because that is what is already sitting in `localStorage` under
 * `blo:conversation`, and a thread saved yesterday has to load today. What
 * changes is whose word this is: it mirrors Anthropic's field names
 * (`stop_reason`, `tool_use_id`, `is_error`) on purpose, but it is declared
 * here, by us, as the public map's own contract — not imported from the SDK.
 *
 * The agentic loop over these blocks still runs in the BROWSER
 * (`useChat.ts`'s `sendMessage`), not on the server. Moving that loop
 * server-side, the way the library chat's loop already is, is phase-10 debt
 * and out of scope here (spec `phase16-spec-inference-coop.md`, P16-3).
 *
 * The server has its own copy of these same types in
 * `server/src/services/publicChatBlocks.ts` — it cannot import this file (the
 * two sides compile under different `tsconfig` roots; `server/tsconfig.json`
 * sets `rootDir: "./src"` and nothing outside it is includable), so the
 * contract is written twice on purpose rather than faked with a cross-root
 * import.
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
  /** Set when the tool call failed or its arguments were refused. The
   *  client never sets this today — a failed tool call is reported as
   *  ordinary text in `content` — but the field is part of the wire
   *  shape this file is naming, not changing. */
  is_error?: boolean
}

export type PublicChatBlock = PublicChatTextBlock | PublicChatToolUseBlock | PublicChatToolResultBlock

export interface PublicChatMessage {
  role: 'user' | 'assistant'
  content: PublicChatBlock[] | string
}

/**
 * Why the model stopped, in the public map's own words.
 *
 * `'end_turn'` keeps Anthropic's exact spelling (not `ModelClient`'s `'end'`)
 * because it is what every thread already in `localStorage` has written
 * under `stopReason`, and `useChat.ts` reads it with `!== 'tool_use'` rather
 * than an exhaustive switch — changing the spelling would silently change
 * behaviour for a thread saved before this file existed.
 */
export type PublicChatStopReason = 'end_turn' | 'tool_use' | 'max_tokens' | 'refusal' | 'other'

export interface PublicChatResponse {
  message: {
    content: PublicChatBlock[]
    stop_reason: PublicChatStopReason
  }
  stopReason: PublicChatStopReason
}
