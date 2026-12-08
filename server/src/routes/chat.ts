import { Router } from 'express'
import { chatHaiku, type ClientChatContext } from '../services/haiku.js'
import type { PublicChatMessage } from '../services/publicChatBlocks.js'
import { settleReservation } from '../middleware/budget.js'
import { recordUsage, hashIp } from '../services/usageStore.js'
import { costUsd } from '../services/modelPrices.js'
import { themesFromMessages } from '../prompt/themes.js'
import { listInternalLayers } from '../services/internalLayers.js'
import { isLibraryEnabled } from '../services/libraryDb.js'

const router = Router()

/** Ceiling on the serialized history sent to the model. ~12k tokens at
 *  4 chars/token — comfortably under the per-IP daily cap so a single
 *  request can never exhaust a whole day's allowance. */
const MAX_HISTORY_CHARS = 48_000

/** Only roles a client is allowed to submit. Anything else (or a
 *  role field of the wrong type) is rejected outright. */
const ALLOWED_ROLES = new Set(['user', 'assistant'])

/** Content blocks the client legitimately produces: plain text, and the
 *  tool_use/tool_result pairs from the map-tool loop. */
const ALLOWED_BLOCK_TYPES = new Set(['text', 'tool_use', 'tool_result'])

export function validateMessages(messages: unknown): string | null {
  if (!Array.isArray(messages) || messages.length === 0) {
    return 'messages array is required and must be non-empty'
  }
  if (messages.length > 40) {
    return 'Conversation too long. Please start a new chat.'
  }
  for (const m of messages) {
    if (!m || typeof m !== 'object') return 'Each message must be an object'
    const msg = m as { role?: unknown; content?: unknown }
    if (typeof msg.role !== 'string' || !ALLOWED_ROLES.has(msg.role)) {
      return 'Each message requires role "user" or "assistant"'
    }
    if (typeof msg.content === 'string') continue
    if (Array.isArray(msg.content)) {
      for (const block of msg.content) {
        const type = (block as { type?: unknown })?.type
        if (typeof type !== 'string' || !ALLOWED_BLOCK_TYPES.has(type)) {
          return 'Unsupported message content block'
        }
      }
      continue
    }
    return 'Each message requires role and content'
  }
  let serializedLength: number
  try {
    serializedLength = JSON.stringify(messages).length
  } catch {
    return 'Messages are not serializable'
  }
  if (serializedLength > MAX_HISTORY_CHARS) {
    return 'Conversation too large. Please start a new chat.'
  }
  return null
}

/**
 * POST /api/chat
 *
 * Body: { messages, context? }
 *   - messages: the public map's own message history shape (P16-3,
 *     src/lib/publicChat.ts / services/publicChatBlocks.ts) — not an SDK
 *     type. The browser owns the agentic loop and posts its whole thread
 *     back on every call.
 *   - context.activeFilters: threshold filters currently applied on the map
 *     (Phase 4b). Server includes them in the system prompt so the LLM
 *     knows not to clobber user-set filters unless asked.
 *   - context.view: what is on screen — layers, filters, states, limit, the
 *     focused record, the county open, the camera (MW-6). The same
 *     `PaneContext` the library chat posts, rendered by the same renderer
 *     (`services/viewContext.ts`), resolved against the server's own
 *     registries, and capped. Optional: a client that posts only
 *     `activeFilters` still works exactly as before.
 *
 * Server is stateless — no conversation storage.
 */
router.post('/api/chat', async (req, res) => {
  const { messages, context } = req.body as {
    messages?: PublicChatMessage[]
    context?: ClientChatContext
  }

  const validationError = validateMessages(messages)
  if (validationError) {
    res.status(400).json({ error: validationError })
    return
  }

  const clientIp = (res.locals.clientIp as string) || 'unknown'
  const reserved = (res.locals.budgetReservation as number) || 0
  const tier = (res.locals.authTier as string) || 'normal'
  const themes = themesFromMessages(messages)
  const start = Date.now()
  try {
    // P5-26: a logged-in team member's prompt also knows the internal layers.
    const internal = res.locals.internalUser && isLibraryEnabled() ? await listInternalLayers().catch(() => []) : []
    // MW-6: `attachInternalUser` never denies — it only says whether this
    // request carries a team member — so it is also what decides whether
    // `context.view` may name an internal layer back.
    const result = await chatHaiku(messages!, context, internal, undefined, {
      internalUser: !!res.locals.internalUser,
    })
    settleReservation(clientIp, reserved, result.usedTokens)
    recordUsage({
      ts: start,
      path: '/api/chat',
      status: 200,
      durationMs: Date.now() - start,
      inputTokens: result.inputTokens,
      outputTokens: result.outputTokens,
      // A logged-in user's turn on the public map is the team's spend.
      tier: res.locals.internalUser ? 'internal' : tier,
      themes,
      ipHash: hashIp(clientIp),
      model: result.served.servedModel,
      provider: result.served.servedProvider,
      cacheReadTokens: result.usage.cacheRead,
      reasoningTokens: result.usage.reasoning,
      costUsd: costUsd(result.served.servedModel, result.usage),
    })
    res.json({
      message: result.message,
      stopReason: result.stopReason,
    })
  } catch (err: any) {
    settleReservation(clientIp, reserved, 0)
    recordUsage({
      ts: start,
      path: '/api/chat',
      status: 502,
      durationMs: Date.now() - start,
      inputTokens: 0,
      outputTokens: 0,
      // A logged-in user's turn on the public map is the team's spend.
      tier: res.locals.internalUser ? 'internal' : tier,
      themes,
      ipHash: hashIp(clientIp),
    })
    console.error('Chat error:', err?.message || err)
    res.status(502).json({ error: 'Service temporarily unavailable' })
  }
})

export default router
