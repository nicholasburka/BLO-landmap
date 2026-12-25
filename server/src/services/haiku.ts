import { buildSystemPrompt, VALID_LAYER_IDS } from '../prompt/systemPrompt.js'
import { buildChatPrompt } from '../prompt/chatPrompt.js'
import { TOOL_DEFINITIONS } from '../prompt/toolDefinitions.js'
import { renderInternalLayersContext, internalCountyIds } from '../prompt/internalLayersContext.js'
import type { InternalLayerManifestEntry } from './internalLayers.js'
import { renderSituation } from './chatSituation.js'
import type { PaneContext } from './viewContext.js'
import { resolveRoute, trackProvenance, type ModelProvenance } from './modelConfig.js'
import type { ModelClient, ModelMessage, ModelResponse, ModelToolResult, ModelUsage } from './modelClient.js'
import { chatTools, clipToolResult, renderToolResult, type ChatTool } from './chatLoop.js'
import { McpToolError, type McpToolContext } from './mcpTools.js'
import {
  modelResponseToPublicMessage,
  publicHistoryToModelMessages,
  type PublicChatMessage,
  type PublicChatResponse,
} from './publicChatBlocks.js'

export interface LayerSelection {
  layerId: string
  weight: number
  direction: 'higher_better' | 'lower_better'
}

export interface ScoringFilter {
  layerId: string
  operator: 'greater_than' | 'less_than' | 'between'
  value: number
  max?: number
}

export interface QueryResponse {
  layers: LayerSelection[]
  filters?: ScoringFilter[]
  limit?: number
  explanation: string
}

const VALID_OPERATORS = new Set(['greater_than', 'less_than', 'between'])

const systemPrompt = buildSystemPrompt()
const chatSystemPrompt = buildChatPrompt()

export interface QueryResult {
  response: QueryResponse
  /** input + output tokens for this call — routes settle the budget reservation with it */
  usedTokens: number
  inputTokens: number
  outputTokens: number
  /** Who was asked and who actually answered (P16-6). `routes/query.ts`
   *  records THIS, not the route's configured target — a fallback round
   *  must be billed and logged under the model that actually served it. */
  served: ModelProvenance
  /** The same input/output totals as `inputTokens`/`outputTokens`, plus the
   *  cache-read/reasoning breakdown `usageStore.ts` records (P16-4b) — the
   *  one call this makes IS the response's own usage, verbatim. */
  usage: ModelUsage
}

/** Layer ids the model may use: the public registry plus, for internal
 *  sessions, the internal county layers (P5-26). */
export function validLayerIdsFor(internal: InternalLayerManifestEntry[]): Set<string> {
  return new Set([...VALID_LAYER_IDS, ...internalCountyIds(internal)])
}

export async function queryHaiku(
  userPrompt: string,
  internal: InternalLayerManifestEntry[] = [],
  client?: ModelClient,
): Promise<QueryResult> {
  const validIds = validLayerIdsFor(internal)
  // Haiku by default — the public map is cheap and anonymous, and stays on it
  // even once a second provider exists (spec, decision 2). `PUBLIC_CHAT_MODEL`
  // moves both of this file's calls, and `PUBLIC_CHAT_MAX_TOKENS` caps them.
  const route = resolveRoute('public_chat')
  const provenance = trackProvenance({ model: route.model, provider: route.provider }, 'public map query')
  const response = await (client ?? route.client).complete({
    model: route.model,
    maxTokens: route.maxTokens,
    system: systemPrompt + renderInternalLayersContext(internal, { listLayersTool: false }),
    messages: [{ role: 'user', text: userPrompt }],
  })
  provenance.record(response)
  const served = provenance.served()
  const usage = response.usage
  const inputTokens = response.usage.input
  const outputTokens = response.usage.output
  const usedTokens = inputTokens + outputTokens

  const text = response.text.trim()
  if (!text) {
    return { response: { layers: [], explanation: 'Unable to process query.' }, usedTokens, inputTokens, outputTokens, served, usage }
  }

  // Parse JSON from response
  let parsed: QueryResponse
  try {
    parsed = JSON.parse(text)
  } catch {
    // Try to extract JSON from markdown code blocks
    const jsonMatch = text.match(/```(?:json)?\s*([\s\S]*?)```/)
    if (jsonMatch) {
      try {
        parsed = JSON.parse(jsonMatch[1])
      } catch {
        return { response: { layers: [], explanation: 'Unable to parse response. Please try rephrasing your query.' }, usedTokens, inputTokens, outputTokens, served, usage }
      }
    } else {
      return { response: { layers: [], explanation: 'Unable to parse response. Please try rephrasing your query.' }, usedTokens, inputTokens, outputTokens, served, usage }
    }
  }

  return { response: sanitizeQueryResponse(parsed, validIds), usedTokens, inputTokens, outputTokens, served, usage }
}

/** Keep only layer ids the session may use, clamp weights/limits, clean filters. */
export function sanitizeQueryResponse(parsed: QueryResponse, validIds: Set<string> = VALID_LAYER_IDS): QueryResponse {
  // Validate structure
  if (!parsed.layers || !Array.isArray(parsed.layers)) {
    return { layers: [], explanation: parsed.explanation || 'Invalid response format.' }
  }

  // Filter to valid layer IDs and clamp weights
  const validLayers = parsed.layers
    .filter((l: any) => l && typeof l.layerId === 'string' && validIds.has(l.layerId))
    .map((l: any) => ({
      layerId: l.layerId,
      weight: Math.max(1, Math.min(10, Math.round(l.weight))),
      direction: l.direction === 'lower_better' ? 'lower_better' as const : 'higher_better' as const,
    }))

  // Validate and clean filters
  let validFilters: ScoringFilter[] | undefined
  if (Array.isArray(parsed.filters)) {
    validFilters = parsed.filters
      .filter((f: any) =>
        f &&
        typeof f.layerId === 'string' &&
        validIds.has(f.layerId) &&
        typeof f.operator === 'string' &&
        VALID_OPERATORS.has(f.operator) &&
        typeof f.value === 'number' &&
        !isNaN(f.value)
      )
      .map((f: any) => {
        const out: ScoringFilter = {
          layerId: f.layerId,
          operator: f.operator,
          value: f.value,
        }
        if (f.operator === 'between' && typeof f.max === 'number' && !isNaN(f.max)) {
          out.max = f.max
        }
        return out
      })
    if (validFilters.length === 0) validFilters = undefined
  }

  // Clamp limit to 1-50
  let validLimit: number | undefined
  if (typeof parsed.limit === 'number' && !isNaN(parsed.limit)) {
    validLimit = Math.max(1, Math.min(50, Math.round(parsed.limit)))
  }

  return {
    layers: validLayers,
    filters: validFilters,
    limit: validLimit,
    explanation: parsed.explanation || 'Query processed.',
  }
}

// ============= Phase 3: Chat with tool use =============

export interface ChatResponse {
  /** The full assistant message (content blocks) — forwarded to client as-is,
   *  in the public map's own wire shape (src/lib/publicChat.ts,
   *  services/publicChatBlocks.ts), not an SDK type. */
  message: PublicChatResponse['message']
  /** Whether the model stopped to call tools (vs finished the turn) */
  stopReason: PublicChatResponse['stopReason']
  /** input + output tokens for this call — routes settle the budget reservation with it */
  usedTokens: number
  inputTokens: number
  outputTokens: number
  /** Who was asked and who actually answered (P16-6). `routes/chat.ts`
   *  records THIS, not the route's configured target — a fallback round
   *  must be billed and logged under the model that actually served it. */
  served: ModelProvenance
  /** The same input/output totals as `inputTokens`/`outputTokens`, plus the
   *  cache-read/reasoning breakdown `usageStore.ts` records (P16-4b) — the
   *  one call this makes IS the response's own usage, verbatim. */
  usage: ModelUsage
}

/** Context the client sends alongside the message history.
 *  Used to let the LLM know about map state it couldn't otherwise see. */
export interface ClientChatContext {
  /** Currently-applied threshold filters. LLM is instructed to preserve
   *  them across tool calls unless the user asks to change them. */
  activeFilters?: ScoringFilter[]
  /**
   * MW-6: everything else on screen — layers drawn, the focused record, the
   * county open, the camera — in the shape the library chat's pane has sent
   * since P14-3, so one renderer and one set of caps cover both surfaces.
   *
   * `activeFilters` is NOT folded into it. Old clients still post only that
   * field, and `view.filters` says what is on screen while `activeFilters`
   * carries the preserve/replace/clear rules the tool loop needs — two jobs
   * that happen to read the same numbers.
   */
  view?: PaneContext
}

function renderActiveFiltersContext(ctx?: ClientChatContext, validIds: Set<string> = VALID_LAYER_IDS): string {
  const raw = ctx?.activeFilters
  if (!Array.isArray(raw) || raw.length === 0) return ''
  // Everything rendered here lands in the SYSTEM prompt, so client-supplied
  // strings must not pass through verbatim — an attacker-crafted layerId is
  // a prompt injection. Only known layer ids, known operators, and finite
  // numbers survive.
  const filters = raw.filter(
    (f): f is ScoringFilter =>
      !!f &&
      typeof f.layerId === 'string' &&
      validIds.has(f.layerId) &&
      typeof f.operator === 'string' &&
      VALID_OPERATORS.has(f.operator) &&
      typeof f.value === 'number' &&
      Number.isFinite(f.value) &&
      (f.max === undefined || (typeof f.max === 'number' && Number.isFinite(f.max))),
  )
  if (filters.length === 0) return ''
  const rendered = filters.map(f => {
    const op = f.operator
    if (op === 'between') return `${f.layerId} between ${f.value} and ${f.max ?? '?'}`
    const symbol = op === 'greater_than' ? '>' : op === 'less_than' ? '<' : '?'
    return `${f.layerId} ${symbol} ${f.value}`
  }).join(', ')
  return [
    '',
    '## Active filters on the map right now',
    '',
    `The user has these threshold filters applied: ${rendered}.`,
    '',
    'Rules for `filters` in set_layer_selection calls:',
    '- **Preserve** (include exact same filter objects in your `filters` field) when the user is refining scoring, adding layers, or asking anything that does not mention the filter.',
    '- **Replace** (emit a new array with different thresholds) when the user asks to change a threshold (e.g. "use 40% instead").',
    '- **Clear** (emit an empty array `"filters": []` — NOT omit the field, NOT say "done" without emitting) when the user asks to clear, remove, or drop a filter. Omitting the field means "keep as-is" in this system.',
    '- **Add** (include old filters plus the new one) when the user adds a new criterion alongside existing ones.',
  ].join('\n')
}

/** How many times one round trip may read the layer list before the model
 *  has to answer or draw. */
const LAYER_LOOKUP_PASSES = 3
const LAYER_LOOKUP_NAMES = new Set(['list_layers', 'get_layer'])
/** Both lookups read the layer manifest and nothing about the caller, so
 *  there is no caller to hand them. */
const LOOKUP_CONTEXT = undefined as unknown as McpToolContext

/** The library chat's own `list_layers` and `get_layer` — one definition,
 *  one handler, whichever chat asks. */
function layerLookupTools(): ChatTool[] {
  return chatTools({ map: false }).filter(t => LAYER_LOOKUP_NAMES.has(t.name))
}

function addUsage(total: ModelUsage, round: ModelUsage): void {
  total.input += round.input
  total.output += round.output
  if (round.cacheRead !== undefined) total.cacheRead = (total.cacheRead ?? 0) + round.cacheRead
  if (round.reasoning !== undefined) total.reasoning = (total.reasoning ?? 0) + round.reasoning
}

/** One result per call in the response: a lookup is run; a map tool called
 *  in the same breath is not, and is told to come again. */
async function answerLookups(response: ModelResponse, lookups: ChatTool[]): Promise<ModelToolResult[]> {
  const results: ModelToolResult[] = []
  for (const call of response.toolCalls) {
    const tool = lookups.find(t => t.name === call.name)
    if (!tool) {
      results.push({
        toolCallId: call.id,
        content: `Not run: ${call.name} was called together with a layer lookup. Read the lookup’s result, then call ${call.name} again.`,
        isError: true,
      })
      continue
    }
    const parsed = call.argumentError
      ? { ok: false as const, error: `Those arguments could not be read — ${call.argumentError}.` }
      : tool.parse(call.input)
    if (!parsed.ok) {
      results.push({ toolCallId: call.id, content: parsed.error, isError: true })
      continue
    }
    try {
      const data = await tool.run(parsed.value, LOOKUP_CONTEXT)
      results.push({ toolCallId: call.id, content: clipToolResult(tool.name, renderToolResult(data)) })
    } catch (err) {
      if (!(err instanceof McpToolError)) console.warn('[public chat] layer lookup failed —', (err as Error)?.message)
      results.push({
        toolCallId: call.id,
        content: err instanceof McpToolError ? err.message : 'That lookup failed. Answer from the list above.',
        isError: true,
      })
    }
  }
  return results
}

/**
 * Send a multi-turn conversation to the public map's model, with tool use
 * enabled. `messages` is the posted history in the public map's own wire
 * shape (`PublicChatMessage[]`) — the browser runs the agentic loop, so this
 * is one round, not a loop.
 */
export async function chatHaiku(
  messages: PublicChatMessage[],
  context?: ClientChatContext,
  internal: InternalLayerManifestEntry[] = [],
  client?: ModelClient,
  /**
   * MW-6. `internal` above is the MANIFEST; this is the PERMISSION. The
   * public map answers logged-out readers on the same route, so whether an
   * internal layer may be named back has to be stated by the route rather
   * than inferred from whether the manifest happens to be empty.
   */
  session: { internalUser?: boolean } = {},
): Promise<ChatResponse> {
  // MW-6: the same block, the same renderer and the same caps as the library
  // chat's pane — placed where the filters block goes, at the tail of the
  // system prompt, with the view first because the filter rules below it are
  // instructions about what the view describes.
  const view = await renderSituation(context?.view, {
    internal: session.internalUser === true,
    layers: internal,
  })
  // RF-4: a logged-in reader on the public map has the layers the library
  // chat has — the same list, and the same two tools to read it with.
  const lookups = session.internalUser === true && internal.length ? layerLookupTools() : []
  const systemWithContext =
    chatSystemPrompt +
    renderInternalLayersContext(internal, { listLayersTool: lookups.length > 0 }) +
    (view ? `\n${view}\n` : '') +
    renderActiveFiltersContext(context, validLayerIdsFor(internal))
  const route = resolveRoute('public_chat')
  const provenance = trackProvenance({ model: route.model, provider: route.provider }, 'public map chat')
  const modelMessages: ModelMessage[] = publicHistoryToModelMessages(messages)
  const usage: ModelUsage = { input: 0, output: 0 }
  let response: ModelResponse
  // The browser runs the map tools and posts back; a layer lookup is ours,
  // so it is answered here and the model asked again, within this one round
  // trip. The last pass withdraws the lookups, so what goes to the browser
  // never names a tool it cannot run.
  for (let pass = 0; ; pass++) {
    const offerLookups = lookups.length > 0 && pass < LAYER_LOOKUP_PASSES
    response = await (client ?? route.client).complete({
      model: route.model,
      maxTokens: route.maxTokens,
      system: systemWithContext,
      tools: offerLookups ? [...TOOL_DEFINITIONS, ...lookups.map(t => t.definition)] : TOOL_DEFINITIONS,
      messages: modelMessages,
    })
    provenance.record(response)
    addUsage(usage, response.usage)
    if (!offerLookups || !response.toolCalls.some(call => lookups.some(t => t.name === call.name))) break
    modelMessages.push({
      role: 'assistant',
      ...(response.text ? { text: response.text } : {}),
      toolCalls: response.toolCalls,
      ...(response.reasoning ? { reasoning: response.reasoning } : {}),
    })
    modelMessages.push({ role: 'tool_results', results: await answerLookups(response, lookups) })
  }

  const publicMessage = modelResponseToPublicMessage(response)
  return {
    message: publicMessage.message,
    stopReason: publicMessage.stopReason,
    usedTokens: usage.input + usage.output,
    inputTokens: usage.input,
    outputTokens: usage.output,
    served: provenance.served(),
    usage,
  }
}
