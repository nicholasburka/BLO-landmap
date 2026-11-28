import { describe, it, expect } from 'vitest'
import { MODEL_PRICES, EUR_TO_USD, costUsd, displayNameFor } from './modelPrices.js'

/**
 * P16-4: dollars, not tokens. Every number here is checked against the
 * spec's models table (`specs/phase16-spec-inference-coop.md`, "The models
 * that matter here") and the ticket's own Anthropic figures, so a price typo
 * fails a test instead of showing up on a bill.
 */

describe('costUsd', () => {
  it('prices a Sonnet 5 turn — 40,000 in, 3,000 out, 8,000 cache-read', () => {
    // $2/MTok in, $10/MTok out, $0.20/MTok cache-read (the ticket's figures).
    // 40,000 * 2 / 1e6 = 0.08; 3,000 * 10 / 1e6 = 0.03; 8,000 * 0.2 / 1e6 = 0.0016.
    const cost = costUsd('claude-sonnet-5', { input: 40_000, output: 3_000, cacheRead: 8_000 })
    expect(cost).toBeCloseTo(0.1116, 10)
  })

  it('returns null — never 0 — for a model the table does not know', () => {
    expect(costUsd('some-model-nobody-priced', { input: 1000, output: 1000 })).toBeNull()
  })

  it('is 0 for a KNOWN model with zero usage, distinct from an unknown model', () => {
    expect(costUsd('claude-sonnet-5', { input: 0, output: 0 })).toBe(0)
  })

  it('strips a provider prefix before the lookup', () => {
    const prefixed = costUsd('anthropic:claude-sonnet-5', { input: 1_000_000, output: 0 })
    const bare = costUsd('claude-sonnet-5', { input: 1_000_000, output: 0 })
    expect(prefixed).toBe(bare)
    expect(prefixed).toBe(2) // $2/MTok in

    const coopPrefixed = costUsd('coop:tinfoil/deepseek-v4-1-flash', { input: 1_000_000, output: 0 })
    expect(coopPrefixed).toBeCloseTo(0.65, 10)
  })

  it('has no price for Opus 5 cache-read, so cache-read tokens fall back to the input rate', () => {
    // Opus 5 is $5/$25 with no cache-read rate given — the ticket only names
    // one for Sonnet 5 and Haiku 4.5. Cache-read tokens must still be priced,
    // at the input rate, per the fallback rule.
    const withCache = costUsd('claude-opus-5', { input: 0, output: 0, cacheRead: 1_000_000 })
    expect(withCache).toBeCloseTo(5, 10) // input rate, not free
  })

  it('prices cache-read at the cheaper rate when the model has one', () => {
    const cacheOnly = costUsd('claude-sonnet-5', { input: 0, output: 0, cacheRead: 1_000_000 })
    expect(cacheOnly).toBeCloseTo(0.2, 10) // cache rate, not the $2 input rate
  })

  it('prices the co-op models at their published USD rates', () => {
    expect(costUsd('tinfoil/deepseek-v4-1-flash', { input: 1_000_000, output: 1_000_000 })).toBeCloseTo(0.65 + 1.45, 10)
    expect(costUsd('tinfoil/glm-5.3', { input: 1_000_000, output: 1_000_000 })).toBeCloseTo(1.8 + 5.75, 10)
    expect(costUsd('tinfoil/gpt-oss-120b', { input: 1_000_000, output: 1_000_000 })).toBeCloseTo(0.15 + 0.6, 10)
  })

  it('converts GreenPT and Regolo EUR prices at the one documented rate', () => {
    expect(EUR_TO_USD).toBeGreaterThan(0)
    const greenpt = MODEL_PRICES['greenpt/glm-5.3']
    expect(greenpt.inputPerMTok).toBeCloseTo(1.1 * EUR_TO_USD, 10)
    expect(greenpt.outputPerMTok).toBeCloseTo(4.4 * EUR_TO_USD, 10)
    const mistral = MODEL_PRICES['regolo/mistral-small-4-119b']
    expect(mistral.inputPerMTok).toBeCloseTo(0.2 * EUR_TO_USD, 10)
    expect(mistral.outputPerMTok).toBeCloseTo(0.7 * EUR_TO_USD, 10)
    const gemma = MODEL_PRICES['regolo/gemma4-31b']
    expect(gemma.inputPerMTok).toBeCloseTo(0.4 * EUR_TO_USD, 10)
    expect(gemma.outputPerMTok).toBeCloseTo(0.6 * EUR_TO_USD, 10)
  })

  it('knows the co-op aliases P16-0 found, priced the same as their canonical id', () => {
    expect(costUsd('deepseek-flash-tee', { input: 1_000_000, output: 0 })).toBe(
      costUsd('tinfoil/deepseek-v4-1-flash', { input: 1_000_000, output: 0 }),
    )
    expect(costUsd('deepseek-flash-green', { input: 1_000_000, output: 0 })).toBe(
      costUsd('tinfoil/deepseek-v4-1-flash', { input: 1_000_000, output: 0 }),
    )
    expect(costUsd('glm-tee', { input: 1_000_000, output: 0 })).toBe(costUsd('tinfoil/glm-5.3', { input: 1_000_000, output: 0 }))
    expect(costUsd('glm-flash-green', { input: 1_000_000, output: 0 })).toBe(costUsd('greenpt/glm-5.3', { input: 1_000_000, output: 0 }))
  })
})

describe('displayNameFor', () => {
  it('names a known model for the dashboard', () => {
    expect(displayNameFor('claude-sonnet-5')).toBe(MODEL_PRICES['claude-sonnet-5'].displayName)
    expect(displayNameFor('tinfoil/deepseek-v4-1-flash')).toBe(MODEL_PRICES['tinfoil/deepseek-v4-1-flash'].displayName)
  })

  it('strips a provider prefix before naming', () => {
    expect(displayNameFor('anthropic:claude-sonnet-5')).toBe(displayNameFor('claude-sonnet-5'))
    expect(displayNameFor('coop:tinfoil/glm-5.3')).toBe(displayNameFor('tinfoil/glm-5.3'))
  })

  it('falls back to the bare id for a model nobody named, rather than a blank', () => {
    expect(displayNameFor('anthropic:some-new-model')).toBe('some-new-model')
  })
})
