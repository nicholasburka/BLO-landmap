/**
 * What one model call cost, in dollars (P16-4).
 *
 * Before this file every usage figure in the app was a token count
 * (`usage.input_tokens + usage.output_tokens` — spec §3), and token counts
 * across providers are not comparable: a co-op model that is 40x cheaper per
 * token than Claude would otherwise show up on `/dashboard` as simply
 * "more tokens," which is not the number anyone asking "what did this cost"
 * wants. This table turns a token count into a dollar figure.
 *
 * `eval/chat/prices.ts` carries a near-identical table, written first because
 * the eval needed a dollar column before this file existed. The two tables
 * are not imported from one another — the eval owns its file, and this one
 * is production's — but their per-model input/output figures are the same
 * numbers from the same source (the spec's models table), so a call priced
 * by both should agree unless cache-read tokens are in play (the eval
 * ignores caching discounts on purpose; see its docstring).
 *
 * Keys are bare canonical ids — `claude-sonnet-5`, `tinfoil/glm-5.3` — never
 * `anthropic:` or `coop:` prefixed. `costUsd` and `displayNameFor` strip a
 * prefix themselves, so a caller can hand either form across.
 */

export interface ModelPrice {
  /** USD per million INPUT tokens (fresh, not served from cache). */
  inputPerMTok: number
  /** USD per million OUTPUT tokens. A model that bills its deliberation
   *  inside the output cap (P16-0 finding 3) is billed here too — Anthropic's
   *  `reasoning` is already counted inside `output`, so it is not priced
   *  twice. */
  outputPerMTok: number
  /** USD per million tokens served from the provider's prompt cache. Absent
   *  means the model (or the spec) names no such rate — `costUsd` then
   *  prices cache-read tokens at `inputPerMTok`, same as a fresh token. */
  cacheReadPerMTok?: number
  /** What `/dashboard` and the chat's provenance line (P16-13) call this
   *  model, instead of its wire id. */
  displayName: string
}

/**
 * The rate GreenPT's and Regolo's EUR prices are converted at, fixed and
 * written down rather than looked up live.
 *
 * A live FX rate would make the SAME call cost a different number of dollars
 * depending on the day it was priced, which is exactly the kind of drift a
 * cost column must not have. **1 EUR = 1.08 USD, 2026-11-27** — the same
 * rate and the same date `eval/chat/prices.ts` uses, so a euro-priced model
 * costs the same number in both tables.
 */
export const EUR_TO_USD = 1.08

function eur(input: number, output: number): { inputPerMTok: number; outputPerMTok: number } {
  return {
    inputPerMTok: Math.round(input * EUR_TO_USD * 10_000) / 10_000,
    outputPerMTok: Math.round(output * EUR_TO_USD * 10_000) / 10_000,
  }
}

/**
 * Per-MTok list price by model id, every model named in the spec's models
 * table ("The models that matter here") plus its two Claude comparison rows,
 * and Opus 5 for the third Anthropic model this server can be pointed at.
 *
 * The co-op aliases P16-0 found in `GET /v1/models` are keyed here too,
 * priced the same as their canonical id — a gateway can serve an alias, and
 * a served-model string of `glm-tee` landing in `usage_events` with no price
 * would be a reporting bug dressed as missing data (the same reasoning
 * `eval/chat/prices.ts` gives for carrying them).
 */
export const MODEL_PRICES: Record<string, ModelPrice> = {
  // Inference co-op — Tinfoil, USD as published.
  'tinfoil/deepseek-v4-1-flash': { inputPerMTok: 0.65, outputPerMTok: 1.45, displayName: 'DeepSeek v4.1 Flash' },
  'deepseek-flash-tee': { inputPerMTok: 0.65, outputPerMTok: 1.45, displayName: 'DeepSeek v4.1 Flash' },
  'deepseek-flash-green': { inputPerMTok: 0.65, outputPerMTok: 1.45, displayName: 'DeepSeek v4.1 Flash' },
  'tinfoil/glm-5.3': { inputPerMTok: 1.8, outputPerMTok: 5.75, displayName: 'GLM 5.3' },
  'glm-tee': { inputPerMTok: 1.8, outputPerMTok: 5.75, displayName: 'GLM 5.3' },
  'tinfoil/gpt-oss-120b': { inputPerMTok: 0.15, outputPerMTok: 0.6, displayName: 'GPT-OSS 120B' },

  // Inference co-op — GreenPT and Regolo, published in EUR.
  'greenpt/glm-5.3': { ...eur(1.1, 4.4), displayName: 'GLM 5.3 (GreenPT)' },
  'glm-flash-green': { ...eur(1.1, 4.4), displayName: 'GLM 5.3 (GreenPT)' },
  'regolo/mistral-small-4-119b': { ...eur(0.2, 0.7), displayName: 'Mistral Small 4' },
  'regolo/gemma4-31b': { ...eur(0.4, 0.6), displayName: 'Gemma 4' },

  // Anthropic — what the library and the public map run today.
  'claude-sonnet-5': { inputPerMTok: 2, outputPerMTok: 10, cacheReadPerMTok: 0.2, displayName: 'Claude Sonnet 5' },
  'claude-haiku-4-5': { inputPerMTok: 1, outputPerMTok: 5, cacheReadPerMTok: 0.1, displayName: 'Claude Haiku 4.5' },
  // No published cache-read rate for Opus 5 in the spec or the ticket — left
  // unset rather than guessed, so `costUsd` falls back to the input rate for
  // its cache-read tokens (same rule as every other unset cache rate here).
  'claude-opus-5': { inputPerMTok: 5, outputPerMTok: 25, displayName: 'Claude Opus 5' },
}

/** `provider:model` → `model`. A bare id (no colon) is returned unchanged —
 *  exactly `modelConfig.parseModelId`'s split, kept local rather than
 *  imported so this file has no dependency on the routing layer; a price
 *  table and a router answer different questions and should not need each
 *  other to compile. */
function stripProviderPrefix(raw: string): string {
  const id = raw.trim()
  const colon = id.indexOf(':')
  return colon === -1 ? id : id.slice(colon + 1).trim()
}

/** The token counts `costUsd` needs. A structural subset of `ModelUsage`
 *  (`modelClient.ts`) — not imported from it, for the same reason the prefix
 *  strip above is not imported from `modelConfig.ts`: this table is a leaf,
 *  and every caller's `ModelUsage` already satisfies this shape. */
export interface UsageForCost {
  input: number
  output: number
  cacheRead?: number
}

/**
 * What one call cost at list price, or `null` for a model this table does
 * not know.
 *
 * `null` and never `0`: a new model id arriving unpriced is a gap in this
 * table, not a free call, and a `0` would silently understate every
 * aggregate it touches. Cache-read tokens are priced at `cacheReadPerMTok`
 * when the model names one, else at the ordinary input rate — a provider
 * that serves a cached token still did some work, so it is never free.
 */
export function costUsd(model: string, usage: UsageForCost): number | null {
  const price = MODEL_PRICES[stripProviderPrefix(model)]
  if (!price) return null
  const cacheReadTokens = usage.cacheRead ?? 0
  const cacheRate = price.cacheReadPerMTok ?? price.inputPerMTok
  return (
    (usage.input * price.inputPerMTok + usage.output * price.outputPerMTok + cacheReadTokens * cacheRate) /
    1_000_000
  )
}

/** What the dashboard and the chat's provenance line (P16-13) call this
 *  model. Falls back to the bare (prefix-stripped) id for one this table
 *  does not name, rather than a blank — a model nobody has priced yet still
 *  deserves a label. */
export function displayNameFor(model: string): string {
  const bare = stripProviderPrefix(model)
  return MODEL_PRICES[bare]?.displayName ?? bare
}
