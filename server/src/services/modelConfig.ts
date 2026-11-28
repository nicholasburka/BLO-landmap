import { failureOf, type AssistantFailureCode } from './assistantCall.js'
import type { ModelClient, ModelRequest, ModelResponse } from './modelClient.js'
import { ANTHROPIC_PROVIDER, anthropicModelClient, resetAnthropicModelClient } from './providers/anthropic.js'
import { createOpenAICompatModelClient } from './providers/openaiCompat.js'

/**
 * Which model answers which route, and who catches it when that one cannot
 * (P16-6).
 *
 * Before this file the choice was spread across four modules — `chatModel()`
 * in the chat loop, `askModel()` in Ask, `publicChatModel()` in the public
 * map's, and a hardcoded Anthropic adapter inside `getModelClient()`. Each
 * read one env var and none of them could name a PROVIDER, so "move the
 * library chat to the co-op and leave everything else on Claude" was not a
 * configuration at all. It is now one variable per route.
 *
 * Three rules hold the design together:
 *
 *  1. **A model id carries its provider.** `anthropic:claude-sonnet-5`,
 *     `coop:tinfoil/deepseek-v4-1-flash`. A bare id means `anthropic:`, so
 *     every value already in a deployment's env keeps working untouched.
 *     Canonical ids only — the co-op lists its aliases as separate ids
 *     (P16-0), and resolving them here would make the served-model check
 *     below a guess instead of an equality.
 *  2. **One adapter instance per provider**, memoised, built on first use.
 *     A route configured for a provider with no key must answer "unavailable"
 *     rather than fail at import; the boot gate (`missingKeys`) is what turns
 *     that into a refusal to start.
 *  3. **A fallback is part of the route, not a caller's problem.** The loops
 *     call `complete()` and nothing else; `withFallback` is the thing that
 *     knows a paused budget is worth asking somebody else about and a refused
 *     request is not.
 *
 * P16-6b: the fallback is per-route (`LIBRARY_CHAT_FALLBACK`, …), not one
 * variable for all four. `MODEL_FALLBACK` stays as the default a route falls
 * back to when it names none of its own — the recipe that motivated this is
 * the assistant route on the co-op with Claude as `MODEL_FALLBACK`, which
 * left the chat and Ask routes (already on Claude) with no co-op safety net
 * because they shared that one variable with the assistant route.
 */

export type RouteName = 'library_chat' | 'library_ask' | 'assistant' | 'public_chat'

export const ROUTE_NAMES: RouteName[] = ['library_chat', 'library_ask', 'assistant', 'public_chat']

/**
 * The co-op's name, used as the id prefix, as the provider stamped on every
 * answer it serves, and in the key variable. One word for one provider: the
 * whole point of recording `servedProvider` is that it can be compared with
 * what was asked for, and it cannot be if the two halves spell it differently.
 */
export const COOP_PROVIDER = 'coop'

/** The gateway, which is LiteLLM and wants the `/v1` (P16-0). */
export const COOP_BASE_URL = 'https://gateway.inference.coop/v1'

/** What each provider's key is called in env. A provider absent from this
 *  table is a provider this server has no adapter for. */
export const PROVIDER_KEY_VARIABLE: Record<string, string> = {
  [ANTHROPIC_PROVIDER]: 'ANTHROPIC_API_KEY',
  [COOP_PROVIDER]: 'INFERENCE_COOP_API_KEY',
}

export const KNOWN_PROVIDERS = Object.keys(PROVIDER_KEY_VARIABLE)

/** One place to ask: a client, and the two words that say who it is. */
export interface ModelTarget {
  client: ModelClient
  /** The id as it goes on the wire — the prefix is config, not a model name. */
  model: string
  provider: string
}

export interface ResolvedRoute extends ModelTarget {
  /** The output ceiling for one call on this route. A ceiling, not a spend:
   *  a short answer costs what a short answer costs, so headroom is free —
   *  and a reasoning model bills its deliberation inside it (P16-0). */
  maxTokens: number
  /**
   * The loop budget (P16-15): rounds this route's turn may take, and tool
   * calls across all of them. Present only on a route that answers over
   * several rounds — today the library chat — and absent on the single-shot
   * ones, where a number nothing reads would just go stale.
   *
   * It is route configuration rather than a constant because it is a
   * PROVIDER's property as much as the product's: P16-12 measured DeepSeek
   * v4.1 Flash at 4 rounds and 5.2 tool calls a turn against Claude's 2.6 and
   * 2.4, and a fifth of its turns died at a cap sized for Claude.
   */
  maxRounds?: number
  maxToolCalls?: number
  /** Present when `MODEL_FALLBACK` names somebody else to ask. `client` is
   *  then already wrapped; this is here so a caller can SAY what the
   *  arrangement is without unwrapping anything. */
  fallback?: ModelTarget
}

interface RouteConfig {
  modelVariable: string
  defaultModel: string
  maxTokensVariable: string
  defaultMaxTokens: number
  /** This route's own fallback (P16-6b). Checked before `MODEL_FALLBACK` —
   *  every route has one, so a route that wants no fallback simply leaves
   *  both this and the shared default unset. */
  fallbackVariable: string
  /** Only a route with a loop has these — see `ResolvedRoute.maxRounds`. */
  maxRoundsVariable?: string
  defaultMaxRounds?: number
  maxToolCallsVariable?: string
  defaultMaxToolCalls?: number
}

/**
 * The library chat's loop, when nothing overrides it.
 *
 * Six rounds because a real research turn is search → read → query → answer,
 * with room for a retry, and because every round is a paid call. Twelve tool
 * calls whatever the rounds spend them on.
 *
 * Both are what a model that answers in one or two rounds needs. A model that
 * reasons before every call needs MORE ROUNDS, not more output tokens, which
 * is why they are now variables — see `LIBRARY_CHAT_MAX_ROUNDS` in
 * `.env.example`.
 */
export const DEFAULT_CHAT_MAX_ROUNDS = 6
export const DEFAULT_CHAT_MAX_TOOL_CALLS = 12

/**
 * When the loop tells the model the turn is nearly over (P16-22).
 *
 * Nothing is said about the budget until one of these is reached, and then
 * one sentence is: *finish*. A counter running from the first round reads as
 * a quota to spend — P16-12 watched DeepSeek research until the cap and then
 * have to be forced — and a model told nothing learns it is out of room when
 * the tools disappear.
 *
 * Beside the defaults because they are the same decision: how much of a turn
 * is research, and when it has to become an answer.
 */
export const FINISH_WHEN_CALLS_LEFT = 5
export const FINISH_WHEN_ROUNDS_LEFT = 2

/**
 * The four routes, their variables and their defaults.
 *
 * The caps are not round numbers somebody liked; each is a bug that was paid
 * for. The library chat's 4,000 is P13-5: at 1,500 the lead's own starter-pack
 * question spent round four's whole cap on a thinking block, wrote nothing,
 * and the reader was told "try asking it a shorter way" — untrue, and the
 * wrong instruction. Ask's 1,500 is the same bug one size down. The public
 * map's 2,048 is its chat round's, now shared by its layer-selection pass
 * (raised from 1,024: a JSON object truncated mid-brace is this bug in its
 * fourth coat, and P16-0 watched two co-op models spend a 300-token cap
 * entirely on reasoning).
 */
const ROUTES: Record<RouteName, RouteConfig> = {
  library_chat: {
    modelVariable: 'LIBRARY_CHAT_MODEL',
    defaultModel: `${ANTHROPIC_PROVIDER}:claude-sonnet-5`,
    maxTokensVariable: 'LIBRARY_CHAT_MAX_TOKENS',
    defaultMaxTokens: 4_000,
    fallbackVariable: 'LIBRARY_CHAT_FALLBACK',
    maxRoundsVariable: 'LIBRARY_CHAT_MAX_ROUNDS',
    defaultMaxRounds: DEFAULT_CHAT_MAX_ROUNDS,
    maxToolCallsVariable: 'LIBRARY_CHAT_MAX_TOOL_CALLS',
    defaultMaxToolCalls: DEFAULT_CHAT_MAX_TOOL_CALLS,
  },
  library_ask: {
    modelVariable: 'LIBRARY_ASK_MODEL',
    defaultModel: `${ANTHROPIC_PROVIDER}:claude-sonnet-5`,
    maxTokensVariable: 'LIBRARY_ASK_MAX_TOKENS',
    defaultMaxTokens: 1_500,
    fallbackVariable: 'LIBRARY_ASK_FALLBACK',
  },
  assistant: {
    modelVariable: 'ASSISTANT_MODEL',
    defaultModel: `${ANTHROPIC_PROVIDER}:claude-sonnet-5`,
    maxTokensVariable: 'ASSISTANT_MAX_TOKENS',
    defaultMaxTokens: 1_500,
    fallbackVariable: 'ASSISTANT_FALLBACK',
  },
  public_chat: {
    modelVariable: 'PUBLIC_CHAT_MODEL',
    defaultModel: `${ANTHROPIC_PROVIDER}:claude-haiku-4-5`,
    maxTokensVariable: 'PUBLIC_CHAT_MAX_TOKENS',
    defaultMaxTokens: 2_048,
    fallbackVariable: 'PUBLIC_CHAT_FALLBACK',
  },
}

/** Where the fallback is named for a route that sets none of its own
 *  (P16-6b) — the shared default every route falls back to. */
export const FALLBACK_VARIABLE = 'MODEL_FALLBACK'

function env(name: string): string {
  return (process.env[name] ?? '').trim()
}

/**
 * `provider:model`, or a bare model meaning Anthropic.
 *
 * Split on the FIRST colon only: nothing else in an id is a colon, and the
 * co-op's names carry a slash (`tinfoil/glm-5.3`) which must survive intact.
 * An unknown prefix is returned as it was written rather than refused here —
 * `missingKeys()` reports it as a boot problem naming the route, which is a
 * better error than a parse exception with no route in it.
 */
export function parseModelId(raw: string): { provider: string; model: string } {
  const id = raw.trim()
  const colon = id.indexOf(':')
  if (colon === -1) return { provider: ANTHROPIC_PROVIDER, model: id }
  return { provider: id.slice(0, colon).trim(), model: id.slice(colon + 1).trim() }
}

let coopClient: ModelClient | null = null

function coopModelClient(): ModelClient {
  if (!coopClient) {
    coopClient = createOpenAICompatModelClient({
      baseURL: env('INFERENCE_COOP_BASE_URL') || COOP_BASE_URL,
      apiKey: env('INFERENCE_COOP_API_KEY'),
      provider: COOP_PROVIDER,
    })
  }
  return coopClient
}

function clientFor(provider: string): ModelClient {
  if (provider === ANTHROPIC_PROVIDER) return anthropicModelClient()
  if (provider === COOP_PROVIDER) return coopModelClient()
  throw new Error(
    `No adapter for model provider "${provider}" — known providers are ${KNOWN_PROVIDERS.join(', ')}.`,
  )
}

/** For tests, which share one process: the memoised adapters go, so the next
 *  `resolveRoute` reads today's env. */
export function resetModelConfig(): void {
  coopClient = null
  resetAnthropicModelClient()
}

function positiveInt(raw: string): number | null {
  const value = Number(raw)
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : null
}

function targetFor(id: string): ModelTarget {
  const { provider, model } = parseModelId(id)
  return { client: clientFor(provider), model, provider }
}

/**
 * What `name`'s fallback is set to right now: its own variable when that is
 * set, else the shared `MODEL_FALLBACK`, else `''` (none). One place for this
 * lookup so `resolveRoute` and `missingKeys` can never disagree about which
 * route is covered by which variable.
 */
function routeFallbackId(name: RouteName): string {
  return env(ROUTES[name].fallbackVariable) || env(FALLBACK_VARIABLE)
}

function fallbackFor(name: RouteName, primary: ModelTarget): ModelTarget | undefined {
  const configured = routeFallbackId(name)
  if (!configured) return undefined
  const { provider, model } = parseModelId(configured)
  // Asking the same model on the same provider again is not a fallback, it is
  // a retry — and the codes `withFallback` turns on (a paused budget, a spent
  // rate limit, a provider that is down) are exactly the ones a retry of the
  // same thing cannot fix.
  if (provider === primary.provider && model === primary.model) return undefined
  return { client: clientFor(provider), model, provider }
}

/**
 * What this route asks, and who catches it. Read at call time, never cached:
 * a test sets an env var per case, and a deployment's variables are its
 * configuration rather than a snapshot of its boot.
 */
export function resolveRoute(name: RouteName): ResolvedRoute {
  const config = ROUTES[name]
  const primary = targetFor(env(config.modelVariable) || config.defaultModel)
  const maxTokens = positiveInt(env(config.maxTokensVariable)) ?? config.defaultMaxTokens
  const loop = {
    ...(config.defaultMaxRounds !== undefined
      ? { maxRounds: positiveInt(env(config.maxRoundsVariable ?? '')) ?? config.defaultMaxRounds }
      : {}),
    ...(config.defaultMaxToolCalls !== undefined
      ? { maxToolCalls: positiveInt(env(config.maxToolCallsVariable ?? '')) ?? config.defaultMaxToolCalls }
      : {}),
  }
  const fallback = fallbackFor(name, primary)
  if (!fallback) return { ...primary, maxTokens, ...loop }
  return {
    ...primary,
    maxTokens,
    ...loop,
    fallback,
    client: withFallback(primary, fallback, {
      onFallback: ({ reason }) =>
        console.warn(
          `[model] ${name}: ${primary.provider} ${primary.model} — ${reason}. ` +
            `Asking ${fallback.provider} ${fallback.model} instead.`,
        ),
    }),
  }
}

/** Is this route's provider configured at all? Asked BEFORE a prompt is built
 *  by the passes that have a real fallback of their own (P5-61's unranked
 *  candidate list): with no key the call is a guaranteed failure, and
 *  serialising 80 candidates into a message nobody will send is just latency. */
export function hasKeyForRoute(name: RouteName): boolean {
  const { provider } = parseModelId(env(ROUTES[name].modelVariable) || ROUTES[name].defaultModel)
  const variable = PROVIDER_KEY_VARIABLE[provider]
  return !!variable && !!env(variable)
}

export interface MissingKey {
  /** The route that cannot be served, or whose fallback cannot be — always a
   *  real route, never a generic bucket: "the route" is the whole point of
   *  naming it (P16-6b). The `'fallback'` member stays in the type only so
   *  `index.ts`'s existing switch keeps compiling; this function never emits
   *  it. */
  route: RouteName | 'fallback'
  /** Which half of the route this is about. A missing PRIMARY key fails the
   *  very next request; a missing FALLBACK key is invisible until the day
   *  the primary pauses and there is nobody behind it — exactly the outage
   *  it was configured to cover. */
  slot: 'primary' | 'fallback'
  provider: string
  /** The variable to set. Absent when the provider itself is one we have no
   *  adapter for, which no variable fixes. */
  variable?: string
}

/**
 * Every route whose provider has no key — primary AND fallback — for the
 * boot gate (`index.ts`).
 *
 * Pure but for `process.env`, so the gate is a unit test rather than a server
 * that has to be started to find out. `ANTHROPIC_API_KEY` is no longer
 * special: a deployment with every route on the co-op and only
 * `INFERENCE_COOP_API_KEY` set is correctly configured, and the old gate
 * refused to start it.
 *
 * The fallback half (P16-6b) checks exactly what `resolveRoute` would wire
 * for that route right now — its own variable, else `MODEL_FALLBACK`, else
 * nothing to check — and skips it the same way `fallbackFor` does when it
 * names the route's own provider and model. A configured fallback whose key
 * is absent is a misconfiguration that only an outage would otherwise
 * surface, which is exactly the wrong time to find out.
 */
export function missingKeys(): MissingKey[] {
  const missing: MissingKey[] = []
  const check = (route: RouteName, slot: MissingKey['slot'], provider: string): void => {
    const variable = PROVIDER_KEY_VARIABLE[provider]
    if (!variable) missing.push({ route, slot, provider })
    else if (!env(variable)) missing.push({ route, slot, provider, variable })
  }
  for (const name of ROUTE_NAMES) {
    const primary = parseModelId(env(ROUTES[name].modelVariable) || ROUTES[name].defaultModel)
    check(name, 'primary', primary.provider)

    const configuredFallback = routeFallbackId(name)
    if (!configuredFallback) continue
    const fallback = parseModelId(configuredFallback)
    if (fallback.provider === primary.provider && fallback.model === primary.model) continue
    check(name, 'fallback', fallback.provider)
  }
  return missing
}

// --- The fallback --------------------------------------------------------------

/**
 * The failures worth asking somebody else about.
 *
 * All four mean "nothing is wrong with this request": the budget for the
 * cycle is spent, the rate limit is, the provider is down, or it never
 * answered. Every other code — a refused key, a request the model would
 * refuse anyway, an answer with nothing in it — is a failure a second
 * provider reproduces, so it is rethrown and the reader is told the truth
 * once instead of twice as slowly.
 */
export const FALLBACK_CODES: AssistantFailureCode[] = [
  'provider-budget',
  'rate-limited',
  'provider-unavailable',
  'timeout',
]

export interface FallbackEvent {
  reason: string
  code: AssistantFailureCode
  from: { model: string; provider: string }
  to: { model: string; provider: string }
}

/**
 * A client that asks the primary and, for the four codes above, asks the
 * fallback the SAME request once.
 *
 * It wraps `complete`, not a turn, which is the whole reason it is this small:
 * a loop calls `complete` once per round, so a budget pause arriving at round
 * three of five is caught at round three. Nothing in either loop knows this
 * happened except by reading `fellBack` off the response.
 *
 * The model id is the one thing the retry changes — the fallback is a
 * different model and asking it for the primary's id would be asking for
 * something it does not serve.
 */
export function withFallback(
  primary: ModelTarget,
  fallback: ModelTarget,
  options: { onFallback?: (event: FallbackEvent) => void } = {},
): ModelClient {
  return {
    async complete(request: ModelRequest): Promise<ModelResponse> {
      try {
        return await primary.client.complete(request)
      } catch (err: unknown) {
        const { reason, code } = failureOf(err)
        if (!FALLBACK_CODES.includes(code)) throw err
        options.onFallback?.({
          reason,
          code,
          from: { model: primary.model, provider: primary.provider },
          to: { model: fallback.model, provider: fallback.provider },
        })
        // Not caught: if the fallback fails too there is nobody left to ask,
        // and the reader is owed the second failure rather than the first.
        const response = await fallback.client.complete({ ...request, model: fallback.model })
        return { ...response, fellBack: true }
      }
    },
  }
}

// --- Provenance ----------------------------------------------------------------

/**
 * Who was asked and who actually answered, for one turn.
 *
 * Stored on the assistant message and sent on the `done` event, because a
 * score or a reader's answer served by a different model than we think is the
 * worst kind of silent (spec §B).
 */
export interface ModelProvenance {
  /** What this route asked for. */
  model: string
  provider: string
  /**
   * What answered the last round. Equal to the above on the ordinary path,
   * and when nothing answered at all — a turn that failed before any round
   * returned records what it ASKED, which is the only true thing it knows.
   */
  servedModel: string
  servedProvider: string
  /** True when ANY round of this turn was served by the fallback. */
  fellBack: boolean
}

export interface ProvenanceTracker {
  record(response: ModelResponse): void
  served(): ModelProvenance
}

/**
 * Fold every round's response into one provenance record.
 *
 * The served-model check lives here so both loops get it from one place. It
 * is a warning and a stored field, never an error to the reader: the answer
 * in front of them is a real answer, and "a gateway rerouted us" is an
 * admin's problem. `label` names the turn in the log — there are no request
 * ids in this server, so it carries whatever identifies the turn instead.
 */
export function trackProvenance(target: { model: string; provider: string }, label: string): ProvenanceTracker {
  const served: ModelProvenance = {
    model: target.model,
    provider: target.provider,
    servedModel: target.model,
    servedProvider: target.provider,
    fellBack: false,
  }
  let warned = false
  return {
    record(response: ModelResponse): void {
      served.servedModel = response.model
      served.servedProvider = response.provider
      if (response.fellBack) served.fellBack = true
      const rerouted =
        !response.fellBack && response.provider === target.provider && response.model !== target.model
      if (rerouted && !warned) {
        warned = true
        console.warn(
          `[model] ${label}: asked ${target.provider} for ${target.model} and was answered by ` +
            `${response.model}. The answer stands; the configuration does not match what is served.`,
        )
      }
    },
    served(): ModelProvenance {
      return { ...served }
    },
  }
}
