import type { ModelUsage } from '../../src/services/modelClient.js'

/**
 * List price per million tokens, for an ESTIMATE and nothing more (P16-10).
 *
 * `services/modelPrices.ts` is P16-4's and does not exist yet. The eval needs
 * a dollar column before then — a comparison across five models whose prices
 * differ by 40× is not readable in tokens — so the table lives here and P16-4
 * can lift it wholesale. When it does, this file becomes a re-export.
 *
 * Not a bill. It ignores caching discounts, the co-op's $15 monthly credit,
 * and every other thing that moves a real invoice. It is here so "which model
 * can answer the library's questions, and what would a month of it cost?" has
 * a number in front of it instead of a shrug.
 *
 * Numbers from the spec's models table (`specs/phase16-spec-inference-coop.md`,
 * "The models that matter here"), checked 2026-11-27.
 */

export interface TokenPrice {
  /** USD per million input tokens. */
  input: number
  /** USD per million output tokens. Reasoning tokens are billed as output
   *  and are already inside `usage.output`, so they are not priced twice. */
  output: number
}

/**
 * The rate the EUR prices are converted at, fixed and written down.
 *
 * GreenPT and Regolo publish in euros. A live FX lookup would make two runs of
 * the same corpus against the same model disagree about cost, which is the one
 * thing a results file must not do, so the rate is a constant and the date it
 * was taken is part of the record: **1 EUR = 1.08 USD, 2026-11-27**.
 */
export const EUR_TO_USD = 1.08

const eur = (input: number, output: number): TokenPrice => ({
  input: Math.round(input * EUR_TO_USD * 10_000) / 10_000,
  output: Math.round(output * EUR_TO_USD * 10_000) / 10_000,
})

/**
 * Per-MTok list price by model id.
 *
 * Keyed by the **canonical** id, with the four co-op aliases P16-0 found in
 * `GET /v1/models` beside them: a gateway can serve an alias, and a row whose
 * cost column says `?` because the served id was `glm-tee` rather than
 * `tinfoil/glm-5.3` would be a reporting bug dressed as missing data.
 */
export const PRICE_PER_MTOK: Record<string, TokenPrice> = {
  // Inference co-op (Tinfoil, USD as published)
  'tinfoil/deepseek-v4-1-flash': { input: 0.65, output: 1.45 },
  'deepseek-flash-tee': { input: 0.65, output: 1.45 },
  'deepseek-flash-green': { input: 0.65, output: 1.45 },
  'tinfoil/glm-5.3': { input: 1.8, output: 5.75 },
  'glm-tee': { input: 1.8, output: 5.75 },
  'tinfoil/gpt-oss-120b': { input: 0.15, output: 0.6 },
  // Inference co-op (GreenPT and Regolo, published in EUR)
  'greenpt/glm-5.3': eur(1.1, 4.4),
  'glm-flash-green': eur(1.1, 4.4),
  'regolo/mistral-small-4-119b': eur(0.2, 0.7),
  'regolo/gemma4-31b': eur(0.4, 0.6),
  // Anthropic, for comparison — what the library and the public map run today
  'claude-sonnet-5': { input: 2, output: 10 },
  'claude-haiku-4-5': { input: 1, output: 5 },
  'claude-opus-5': { input: 5, output: 25 },
  // The fakes. Zero rather than unknown: a `--fake` run must report $0.00 and
  // not "cost unknown", because "this run was free" is a thing the acceptance
  // criteria assert.
  'fake-model': { input: 0, output: 0 },
}

/**
 * What one call cost at list price, or `null` for a model the table does not
 * know.
 *
 * `null` and not zero, deliberately: a new model id arriving with no price is
 * a gap in this table, and a zero would read as a free model and quietly
 * understate a comparison.
 */
export function costUsd(model: string, usage: ModelUsage): number | null {
  const price = PRICE_PER_MTOK[model]
  if (!price) return null
  return (usage.input * price.input + usage.output * price.output) / 1_000_000
}

/** Is there a price for this id at all? Asked before a paid run, so the cost
 *  guard can say "no price for X" rather than estimate nothing. */
export function hasPrice(model: string): boolean {
  return model in PRICE_PER_MTOK
}
