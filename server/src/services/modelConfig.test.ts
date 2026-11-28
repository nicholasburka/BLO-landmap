import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'

import {
  COOP_BASE_URL,
  COOP_PROVIDER,
  FALLBACK_CODES,
  hasKeyForRoute,
  missingKeys,
  parseModelId,
  resetModelConfig,
  resolveRoute,
  trackProvenance,
  withFallback,
  type ModelTarget,
} from './modelConfig.js'
import type { ModelClient, ModelRequest, ModelResponse } from './modelClient.js'
import { textTurn } from '../testutils/fakeModelClient.js'

/**
 * P16-6 — one variable per route, and a fallback that knows what is worth
 * retrying.
 *
 * Nothing here touches a network: the adapters are only ever asked for their
 * identity, and every fallback case is a scripted pair of fakes. The env is
 * the subject of most of it, so every variable this file reads is cleared
 * between cases.
 */

const VARIABLES = [
  'LIBRARY_CHAT_MODEL',
  'LIBRARY_ASK_MODEL',
  'ASSISTANT_MODEL',
  'PUBLIC_CHAT_MODEL',
  'LIBRARY_CHAT_MAX_TOKENS',
  'LIBRARY_CHAT_MAX_ROUNDS',
  'LIBRARY_CHAT_MAX_TOOL_CALLS',
  'LIBRARY_ASK_MAX_TOKENS',
  'ASSISTANT_MAX_TOKENS',
  'PUBLIC_CHAT_MAX_TOKENS',
  'MODEL_FALLBACK',
  'LIBRARY_CHAT_FALLBACK',
  'LIBRARY_ASK_FALLBACK',
  'ASSISTANT_FALLBACK',
  'PUBLIC_CHAT_FALLBACK',
  'INFERENCE_COOP_API_KEY',
  'INFERENCE_COOP_BASE_URL',
  'ANTHROPIC_API_KEY',
]

const original = new Map(VARIABLES.map(name => [name, process.env[name]]))

beforeEach(() => {
  for (const name of VARIABLES) delete process.env[name]
  process.env.ANTHROPIC_API_KEY = 'test-key-not-real'
  resetModelConfig()
})

afterEach(() => {
  for (const [name, value] of original) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
  resetModelConfig()
})

// --- Model ids -----------------------------------------------------------------

describe('a model id carries its provider', () => {
  it('reads a bare id as Anthropic, so every value already in an env keeps working', () => {
    expect(parseModelId('claude-sonnet-5')).toEqual({ provider: 'anthropic', model: 'claude-sonnet-5' })
    expect(resolveRoute('library_ask')).toMatchObject({ provider: 'anthropic', model: 'claude-sonnet-5' })
    process.env.LIBRARY_ASK_MODEL = 'claude-haiku-4-5'
    expect(resolveRoute('library_ask')).toMatchObject({ provider: 'anthropic', model: 'claude-haiku-4-5' })
  })

  it('splits on the first colon only — a co-op id carries a slash, never a second colon', () => {
    expect(parseModelId('coop:tinfoil/deepseek-v4-1-flash')).toEqual({
      provider: 'coop',
      model: 'tinfoil/deepseek-v4-1-flash',
    })
    expect(parseModelId('anthropic:claude-sonnet-5')).toEqual({ provider: 'anthropic', model: 'claude-sonnet-5' })
  })

  it('hands the wire the id without its prefix', () => {
    process.env.INFERENCE_COOP_API_KEY = 'coop-key-not-real'
    process.env.LIBRARY_CHAT_MODEL = `${COOP_PROVIDER}:tinfoil/glm-5.3`
    const route = resolveRoute('library_chat')
    expect(route.model).toBe('tinfoil/glm-5.3')
    expect(route.provider).toBe('coop')
  })

  it('refuses a provider it has no adapter for, naming the ones it has', () => {
    process.env.LIBRARY_CHAT_MODEL = 'openai:gpt-5'
    expect(() => resolveRoute('library_chat')).toThrow(/no adapter for model provider "openai"/i)
    expect(() => resolveRoute('library_chat')).toThrow(/anthropic, coop/)
  })
})

// --- Routes --------------------------------------------------------------------

describe('a provider per route', () => {
  it('defaults every route, with the public map on Haiku', () => {
    expect(resolveRoute('library_chat')).toMatchObject({ provider: 'anthropic', model: 'claude-sonnet-5', maxTokens: 4_000 })
    expect(resolveRoute('library_ask')).toMatchObject({ provider: 'anthropic', model: 'claude-sonnet-5', maxTokens: 1_500 })
    expect(resolveRoute('assistant')).toMatchObject({ provider: 'anthropic', model: 'claude-sonnet-5', maxTokens: 1_500 })
    expect(resolveRoute('public_chat')).toMatchObject({ provider: 'anthropic', model: 'claude-haiku-4-5', maxTokens: 2_048 })
  })

  it('moves one route and leaves the others where they were', () => {
    process.env.INFERENCE_COOP_API_KEY = 'coop-key-not-real'
    process.env.LIBRARY_CHAT_MODEL = 'coop:tinfoil/deepseek-v4-1-flash'
    expect(resolveRoute('library_chat')).toMatchObject({ provider: 'coop', model: 'tinfoil/deepseek-v4-1-flash' })
    expect(resolveRoute('library_ask')).toMatchObject({ provider: 'anthropic', model: 'claude-sonnet-5' })
    expect(resolveRoute('public_chat')).toMatchObject({ provider: 'anthropic', model: 'claude-haiku-4-5' })
  })

  it('takes a cap per route, and keeps the default when the value is nonsense', () => {
    process.env.LIBRARY_CHAT_MAX_TOKENS = '12000'
    process.env.LIBRARY_ASK_MAX_TOKENS = '400'
    process.env.ASSISTANT_MAX_TOKENS = 'nonsense'
    process.env.PUBLIC_CHAT_MAX_TOKENS = '0'
    expect(resolveRoute('library_chat').maxTokens).toBe(12_000)
    expect(resolveRoute('library_ask').maxTokens).toBe(400)
    expect(resolveRoute('assistant').maxTokens).toBe(1_500)
    expect(resolveRoute('public_chat').maxTokens).toBe(2_048)
  })

  it('gives the chat a rounds budget, and the single-shot routes none', () => {
    // P16-15: a model that reasons before each call spends ROUNDS, not output
    // tokens. The chat is the only route with a loop, so it is the only one
    // carrying a loop budget.
    expect(resolveRoute('library_chat')).toMatchObject({ maxRounds: 6, maxToolCalls: 12 })
    expect(resolveRoute('library_ask').maxRounds).toBeUndefined()
    expect(resolveRoute('assistant').maxToolCalls).toBeUndefined()
    expect(resolveRoute('public_chat').maxRounds).toBeUndefined()
  })

  it('takes a rounds and a tool-call budget from the env, and keeps the default when the value is nonsense', () => {
    process.env.LIBRARY_CHAT_MAX_ROUNDS = '10'
    process.env.LIBRARY_CHAT_MAX_TOOL_CALLS = '20'
    expect(resolveRoute('library_chat')).toMatchObject({ maxRounds: 10, maxToolCalls: 20 })
    process.env.LIBRARY_CHAT_MAX_ROUNDS = '0'
    process.env.LIBRARY_CHAT_MAX_TOOL_CALLS = 'plenty'
    expect(resolveRoute('library_chat')).toMatchObject({ maxRounds: 6, maxToolCalls: 12 })
  })

  it('builds one adapter per provider and hands the same instance out again', () => {
    expect(resolveRoute('library_chat').client).toBe(resolveRoute('library_ask').client)
    process.env.INFERENCE_COOP_API_KEY = 'coop-key-not-real'
    process.env.LIBRARY_CHAT_MODEL = 'coop:tinfoil/glm-5.3'
    process.env.LIBRARY_ASK_MODEL = 'coop:tinfoil/gpt-oss-120b'
    expect(resolveRoute('library_chat').client).toBe(resolveRoute('library_ask').client)
    expect(resolveRoute('library_chat').client).not.toBe(resolveRoute('public_chat').client)
  })

  it('defaults the co-op to the gateway, and takes another base URL when it is given one', () => {
    expect(COOP_BASE_URL).toBe('https://gateway.inference.coop/v1')
    process.env.INFERENCE_COOP_API_KEY = 'coop-key-not-real'
    process.env.INFERENCE_COOP_BASE_URL = 'https://gateway.example/v1'
    process.env.PUBLIC_CHAT_MODEL = 'coop:tinfoil/glm-5.3'
    // Nothing observable but that it resolves — the URL reaches the SDK on the
    // first call, which this suite never makes.
    expect(resolveRoute('public_chat').provider).toBe('coop')
  })
})

// --- The boot gate -------------------------------------------------------------

describe('the boot gate (missingKeys)', () => {
  it('is empty with every route on the co-op and only the co-op key set', () => {
    delete process.env.ANTHROPIC_API_KEY
    process.env.INFERENCE_COOP_API_KEY = 'coop-key-not-real'
    process.env.LIBRARY_CHAT_MODEL = 'coop:tinfoil/deepseek-v4-1-flash'
    process.env.LIBRARY_ASK_MODEL = 'coop:tinfoil/deepseek-v4-1-flash'
    process.env.ASSISTANT_MODEL = 'coop:tinfoil/glm-5.3'
    process.env.PUBLIC_CHAT_MODEL = 'coop:tinfoil/glm-5.3'
    expect(missingKeys()).toEqual([])
  })

  it('names the one route left on Anthropic when there is no Anthropic key', () => {
    delete process.env.ANTHROPIC_API_KEY
    process.env.INFERENCE_COOP_API_KEY = 'coop-key-not-real'
    process.env.LIBRARY_CHAT_MODEL = 'coop:tinfoil/deepseek-v4-1-flash'
    process.env.LIBRARY_ASK_MODEL = 'coop:tinfoil/deepseek-v4-1-flash'
    process.env.ASSISTANT_MODEL = 'coop:tinfoil/glm-5.3'
    expect(missingKeys()).toEqual([
      { route: 'public_chat', slot: 'primary', provider: 'anthropic', variable: 'ANTHROPIC_API_KEY' },
    ])
  })

  it('names a route on the co-op with no co-op key', () => {
    process.env.LIBRARY_CHAT_MODEL = 'coop:tinfoil/deepseek-v4-1-flash'
    expect(missingKeys()).toEqual([
      { route: 'library_chat', slot: 'primary', provider: 'coop', variable: 'INFERENCE_COOP_API_KEY' },
    ])
  })

  it('names a provider with no adapter at all, on either slot', () => {
    process.env.ASSISTANT_MODEL = 'openai:gpt-5'
    expect(missingKeys()).toEqual([{ route: 'assistant', slot: 'primary', provider: 'openai' }])
  })

  // --- P16-6b: the fallback is per-route, and missingKeys names it that way --

  it('names every route sharing the global MODEL_FALLBACK when its key is absent', () => {
    // No route names a fallback of its own, so all four inherit the one
    // global default — and all four are reported, by their own name, not by
    // a single generic "fallback" bucket.
    process.env.MODEL_FALLBACK = 'coop:tinfoil/glm-5.3'
    expect(missingKeys()).toEqual([
      { route: 'library_chat', slot: 'fallback', provider: 'coop', variable: 'INFERENCE_COOP_API_KEY' },
      { route: 'library_ask', slot: 'fallback', provider: 'coop', variable: 'INFERENCE_COOP_API_KEY' },
      { route: 'assistant', slot: 'fallback', provider: 'coop', variable: 'INFERENCE_COOP_API_KEY' },
      { route: 'public_chat', slot: 'fallback', provider: 'coop', variable: 'INFERENCE_COOP_API_KEY' },
    ])
  })

  it('names only the routes whose own fallback has no key, leaving the one with its own (satisfied) override alone', () => {
    process.env.INFERENCE_COOP_API_KEY = 'coop-key-not-real'
    // Every PRIMARY is on the co-op (key present), so nothing here is a
    // primary failure — this isolates the fallback check.
    process.env.LIBRARY_CHAT_MODEL = 'coop:tinfoil/glm-5.3'
    process.env.LIBRARY_ASK_MODEL = 'coop:tinfoil/deepseek-v4-1-flash'
    process.env.ASSISTANT_MODEL = 'coop:tinfoil/deepseek-v4-1-flash'
    process.env.PUBLIC_CHAT_MODEL = 'coop:tinfoil/deepseek-v4-1-flash'
    process.env.MODEL_FALLBACK = 'anthropic:claude-sonnet-5'
    delete process.env.ANTHROPIC_API_KEY
    // library_chat's own fallback variable (coop, key present, and a
    // different model than its own primary) overrides the global one
    // (anthropic, key absent) — so only the other three routes, still on the
    // global default, are missing anything.
    process.env.LIBRARY_CHAT_FALLBACK = 'coop:tinfoil/deepseek-v4-1-flash'
    expect(missingKeys()).toEqual([
      { route: 'library_ask', slot: 'fallback', provider: 'anthropic', variable: 'ANTHROPIC_API_KEY' },
      { route: 'assistant', slot: 'fallback', provider: 'anthropic', variable: 'ANTHROPIC_API_KEY' },
      { route: 'public_chat', slot: 'fallback', provider: 'anthropic', variable: 'ANTHROPIC_API_KEY' },
    ])
  })

  it('does not duplicate a FATAL when the fallback names the same provider and model as its route’s primary', () => {
    process.env.ASSISTANT_MODEL = 'coop:tinfoil/deepseek-v4-1-flash'
    process.env.ASSISTANT_FALLBACK = 'coop:tinfoil/deepseek-v4-1-flash'
    // If the same-model guard did not skip the fallback check, this would be
    // TWO identical entries (primary and fallback) rather than one — the
    // "fallback" is the same request again, which `fallbackFor` never wires.
    expect(missingKeys()).toEqual([
      { route: 'assistant', slot: 'primary', provider: 'coop', variable: 'INFERENCE_COOP_API_KEY' },
    ])
  })

  describe('the production recipe (P16-14 / P16-6b)', () => {
    beforeEach(() => {
      process.env.ASSISTANT_MODEL = 'coop:tinfoil/deepseek-v4-1-flash'
      process.env.ASSISTANT_FALLBACK = 'anthropic:claude-sonnet-5'
      process.env.LIBRARY_CHAT_MODEL = 'anthropic:claude-sonnet-5'
      process.env.LIBRARY_CHAT_FALLBACK = 'coop:tinfoil/deepseek-v4-1-flash'
      process.env.LIBRARY_ASK_MODEL = 'anthropic:claude-sonnet-5'
      process.env.LIBRARY_ASK_FALLBACK = 'coop:tinfoil/deepseek-v4-1-flash'
      process.env.PUBLIC_CHAT_MODEL = 'anthropic:claude-haiku-4-5'
      process.env.PUBLIC_CHAT_FALLBACK = 'coop:tinfoil/deepseek-v4-1-flash'
    })

    it('resolves clean with both keys present', () => {
      process.env.INFERENCE_COOP_API_KEY = 'coop-key-not-real'
      // ANTHROPIC_API_KEY is already set by the outer beforeEach.
      expect(missingKeys()).toEqual([])
      expect(resolveRoute('assistant')).toMatchObject({ provider: 'coop', model: 'tinfoil/deepseek-v4-1-flash' })
      expect(resolveRoute('library_chat')).toMatchObject({ provider: 'anthropic', model: 'claude-sonnet-5' })
    })

    it('names exactly the routes that need ANTHROPIC_API_KEY when it is absent', () => {
      process.env.INFERENCE_COOP_API_KEY = 'coop-key-not-real'
      delete process.env.ANTHROPIC_API_KEY
      // The three routes whose PRIMARY is Claude, plus the assistant route's
      // FALLBACK, which is also Claude.
      expect(missingKeys()).toEqual([
        { route: 'library_chat', slot: 'primary', provider: 'anthropic', variable: 'ANTHROPIC_API_KEY' },
        { route: 'library_ask', slot: 'primary', provider: 'anthropic', variable: 'ANTHROPIC_API_KEY' },
        { route: 'assistant', slot: 'fallback', provider: 'anthropic', variable: 'ANTHROPIC_API_KEY' },
        { route: 'public_chat', slot: 'primary', provider: 'anthropic', variable: 'ANTHROPIC_API_KEY' },
      ])
    })

    it('names exactly the routes that need INFERENCE_COOP_API_KEY when it is absent', () => {
      // ANTHROPIC_API_KEY is already set by the outer beforeEach.
      delete process.env.INFERENCE_COOP_API_KEY
      // The assistant route's PRIMARY is the co-op; the other three routes'
      // FALLBACK is the co-op.
      expect(missingKeys()).toEqual([
        { route: 'library_chat', slot: 'fallback', provider: 'coop', variable: 'INFERENCE_COOP_API_KEY' },
        { route: 'library_ask', slot: 'fallback', provider: 'coop', variable: 'INFERENCE_COOP_API_KEY' },
        { route: 'assistant', slot: 'primary', provider: 'coop', variable: 'INFERENCE_COOP_API_KEY' },
        { route: 'public_chat', slot: 'fallback', provider: 'coop', variable: 'INFERENCE_COOP_API_KEY' },
      ])
    })
  })

  it('answers hasKeyForRoute per route, not for Anthropic alone', () => {
    process.env.LIBRARY_CHAT_MODEL = 'coop:tinfoil/glm-5.3'
    expect(hasKeyForRoute('assistant')).toBe(true)
    expect(hasKeyForRoute('library_chat')).toBe(false)
    process.env.INFERENCE_COOP_API_KEY = 'coop-key-not-real'
    expect(hasKeyForRoute('library_chat')).toBe(true)
    delete process.env.ANTHROPIC_API_KEY
    expect(hasKeyForRoute('assistant')).toBe(false)
  })
})

// --- The fallback --------------------------------------------------------------

/** A client that throws once per scripted error, then answers. */
function scripted(responses: (ModelResponse | Error)[], provider: string): { target: ModelTarget; calls: ModelRequest[] } {
  const calls: ModelRequest[] = []
  const queue = [...responses]
  const client: ModelClient = {
    async complete(request: ModelRequest): Promise<ModelResponse> {
      calls.push(request)
      const next = queue.shift()
      if (next instanceof Error) throw next
      if (!next) throw new Error('scripted client ran out of turns')
      return next
    },
  }
  return { target: { client, model: `${provider}-model`, provider }, calls }
}

function sdkError(message: string, status?: number): Error {
  const err = new Error(message) as Error & { status?: number }
  if (status) err.status = status
  return err
}

function answer(provider: string, model: string): ModelResponse {
  return { ...textTurn('Served.'), provider, model }
}

const REQUEST: ModelRequest = {
  model: 'coop-model',
  maxTokens: 100,
  messages: [{ role: 'user', text: 'who serves this?' }],
}

describe('withFallback', () => {
  it('passes the primary’s answer straight through, with no fellBack and no second call', async () => {
    const primary = scripted([answer('coop', 'coop-model')], 'coop')
    const fallback = scripted([answer('anthropic', 'claude-sonnet-5')], 'anthropic')
    const response = await withFallback(primary.target, fallback.target).complete(REQUEST)

    expect(response.provider).toBe('coop')
    expect(response.fellBack).toBeUndefined()
    expect(fallback.calls).toHaveLength(0)
  })

  it.each([
    ['a paused budget', sdkError('This key has exhausted its budget for the cycle.', 429), 'provider-budget'],
    ['a rate limit', sdkError('rate limit exceeded', 429), 'rate-limited'],
    ['a provider that is down', sdkError('Internal server error', 503), 'provider-unavailable'],
    ['a call that never answered', sdkError('Request timed out.'), 'timeout'],
  ])('asks the fallback the same request on %s', async (_name, error, code) => {
    const primary = scripted([error], 'coop')
    const fallback = scripted([answer('anthropic', 'claude-sonnet-5')], 'anthropic')
    const events: string[] = []
    const client = withFallback(primary.target, fallback.target, {
      onFallback: event => events.push(event.code),
    })

    const response = await client.complete(REQUEST)
    expect(response.provider).toBe('anthropic')
    expect(response.fellBack).toBe(true)
    expect(events).toEqual([code])
    // The same request, with the one change the retry cannot avoid: the
    // fallback does not serve the primary's model id.
    expect(fallback.calls[0]).toMatchObject({ messages: REQUEST.messages, maxTokens: 100, model: 'anthropic-model' })
  })

  it('classifies exactly the four codes that mean "nothing is wrong with this request"', () => {
    expect(FALLBACK_CODES).toEqual(['provider-budget', 'rate-limited', 'provider-unavailable', 'timeout'])
  })

  it.each([
    ['a refused key', sdkError('invalid x-api-key', 401)],
    ['a request the model refused', sdkError('invalid_request_error: messages too long', 400)],
  ])('rethrows %s rather than paying a second provider to reproduce it', async (_name, error) => {
    const primary = scripted([error], 'coop')
    const fallback = scripted([answer('anthropic', 'claude-sonnet-5')], 'anthropic')
    await expect(withFallback(primary.target, fallback.target).complete(REQUEST)).rejects.toThrow()
    expect(fallback.calls).toHaveLength(0)
  })

  it('lets the fallback’s own failure through — there is nobody left to ask', async () => {
    const primary = scripted([sdkError('Overloaded', 529)], 'coop')
    const fallback = scripted([sdkError('credit balance is too low', 400)], 'anthropic')
    await expect(withFallback(primary.target, fallback.target).complete(REQUEST)).rejects.toThrow(/credit balance/)
    expect(fallback.calls).toHaveLength(1)
  })

  it('falls back on every round, not just the first', async () => {
    const primary = scripted([sdkError('budget exhausted', 429), sdkError('budget exhausted', 429)], 'coop')
    const fallback = scripted([answer('anthropic', 'a'), answer('anthropic', 'b')], 'anthropic')
    const client = withFallback(primary.target, fallback.target)
    expect((await client.complete(REQUEST)).fellBack).toBe(true)
    expect((await client.complete(REQUEST)).fellBack).toBe(true)
    expect(fallback.calls).toHaveLength(2)
  })

  it('is wired by resolveRoute when MODEL_FALLBACK names somebody else', () => {
    process.env.INFERENCE_COOP_API_KEY = 'coop-key-not-real'
    process.env.LIBRARY_CHAT_MODEL = 'coop:tinfoil/deepseek-v4-1-flash'
    process.env.MODEL_FALLBACK = 'anthropic:claude-sonnet-5'
    const route = resolveRoute('library_chat')
    expect(route.fallback).toMatchObject({ provider: 'anthropic', model: 'claude-sonnet-5' })
    // The route's client is the wrapper, not the co-op adapter itself.
    expect(route.client).not.toBe(resolveRoute('library_ask').client)
  })

  it('does not wrap a fallback that names the same model on the same provider', () => {
    process.env.LIBRARY_ASK_MODEL = 'claude-sonnet-5'
    process.env.MODEL_FALLBACK = 'anthropic:claude-sonnet-5'
    expect(resolveRoute('library_ask').fallback).toBeUndefined()
  })
})

// --- A fallback per route (P16-6b) ----------------------------------------------

describe('a fallback per route', () => {
  it("prefers the route's own fallback variable over the global MODEL_FALLBACK", () => {
    process.env.INFERENCE_COOP_API_KEY = 'coop-key-not-real'
    process.env.LIBRARY_CHAT_FALLBACK = 'coop:tinfoil/deepseek-v4-1-flash'
    process.env.MODEL_FALLBACK = 'anthropic:claude-haiku-4-5'
    expect(resolveRoute('library_chat').fallback).toMatchObject({
      provider: 'coop',
      model: 'tinfoil/deepseek-v4-1-flash',
    })
  })

  it('falls back to the global MODEL_FALLBACK when the route names none of its own', () => {
    process.env.MODEL_FALLBACK = 'anthropic:claude-haiku-4-5'
    expect(resolveRoute('library_ask').fallback).toMatchObject({ provider: 'anthropic', model: 'claude-haiku-4-5' })
  })

  it('names no fallback when neither the route’s own variable nor MODEL_FALLBACK is set', () => {
    expect(resolveRoute('assistant').fallback).toBeUndefined()
  })

  it("ignores the route's own fallback when it names the same provider and model as the primary", () => {
    process.env.ASSISTANT_MODEL = 'claude-sonnet-5'
    process.env.ASSISTANT_FALLBACK = 'anthropic:claude-sonnet-5'
    expect(resolveRoute('assistant').fallback).toBeUndefined()
  })

  it('moves one route to its own fallback and leaves every other route on the global default', () => {
    process.env.INFERENCE_COOP_API_KEY = 'coop-key-not-real'
    // Haiku, not Sonnet: library_chat and library_ask both default to
    // claude-sonnet-5, so a global fallback of claude-sonnet-5 would be
    // (correctly) ignored as a same-model fallback for them — Haiku keeps
    // this test about "which fallback did it pick", not that guard.
    process.env.MODEL_FALLBACK = 'anthropic:claude-haiku-4-5'
    process.env.ASSISTANT_MODEL = 'coop:tinfoil/deepseek-v4-1-flash'
    process.env.ASSISTANT_FALLBACK = 'anthropic:claude-sonnet-5'
    expect(resolveRoute('assistant').fallback).toMatchObject({ provider: 'anthropic', model: 'claude-sonnet-5' })
    // library_chat and library_ask name no fallback of their own, so they
    // still get the shared MODEL_FALLBACK (Haiku, not assistant's Sonnet).
    expect(resolveRoute('library_chat').fallback).toMatchObject({ provider: 'anthropic', model: 'claude-haiku-4-5' })
    expect(resolveRoute('library_ask').fallback).toMatchObject({ provider: 'anthropic', model: 'claude-haiku-4-5' })
  })

  it('resolves the full production recipe (P16-14): each route on its intended model and safety net', () => {
    process.env.INFERENCE_COOP_API_KEY = 'coop-key-not-real'
    process.env.ASSISTANT_MODEL = 'coop:tinfoil/deepseek-v4-1-flash'
    process.env.ASSISTANT_FALLBACK = 'anthropic:claude-sonnet-5'
    process.env.LIBRARY_CHAT_MODEL = 'anthropic:claude-sonnet-5'
    process.env.LIBRARY_CHAT_FALLBACK = 'coop:tinfoil/deepseek-v4-1-flash'
    process.env.LIBRARY_ASK_MODEL = 'anthropic:claude-sonnet-5'
    process.env.LIBRARY_ASK_FALLBACK = 'coop:tinfoil/deepseek-v4-1-flash'
    process.env.PUBLIC_CHAT_MODEL = 'anthropic:claude-haiku-4-5'
    process.env.PUBLIC_CHAT_FALLBACK = 'coop:tinfoil/deepseek-v4-1-flash'
    // Not MODEL_FALLBACK — the whole point of the recipe is that it is unset
    // and every route still has its own safety net.

    expect(resolveRoute('assistant')).toMatchObject({
      provider: 'coop',
      model: 'tinfoil/deepseek-v4-1-flash',
      fallback: { provider: 'anthropic', model: 'claude-sonnet-5' },
    })
    expect(resolveRoute('library_chat')).toMatchObject({
      provider: 'anthropic',
      model: 'claude-sonnet-5',
      fallback: { provider: 'coop', model: 'tinfoil/deepseek-v4-1-flash' },
    })
    expect(resolveRoute('library_ask')).toMatchObject({
      provider: 'anthropic',
      model: 'claude-sonnet-5',
      fallback: { provider: 'coop', model: 'tinfoil/deepseek-v4-1-flash' },
    })
    expect(resolveRoute('public_chat')).toMatchObject({
      provider: 'anthropic',
      model: 'claude-haiku-4-5',
      fallback: { provider: 'coop', model: 'tinfoil/deepseek-v4-1-flash' },
    })
  })
})

// --- Provenance ----------------------------------------------------------------

describe('trackProvenance', () => {
  const target = { model: 'tinfoil/deepseek-v4-1-flash', provider: 'coop' }

  it('records who was asked and who answered', () => {
    const tracker = trackProvenance(target, 'chat 7')
    tracker.record(answer('coop', 'tinfoil/deepseek-v4-1-flash'))
    expect(tracker.served()).toEqual({
      model: 'tinfoil/deepseek-v4-1-flash',
      provider: 'coop',
      servedModel: 'tinfoil/deepseek-v4-1-flash',
      servedProvider: 'coop',
      fellBack: false,
    })
  })

  it('keeps fellBack true for the turn once any round fell back', () => {
    const tracker = trackProvenance(target, 'chat 7')
    tracker.record({ ...answer('anthropic', 'claude-sonnet-5'), fellBack: true })
    tracker.record(answer('coop', 'tinfoil/deepseek-v4-1-flash'))
    expect(tracker.served()).toMatchObject({ fellBack: true, servedProvider: 'coop' })
  })

  it('logs a served-model mismatch once, and never makes it the reader’s problem', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const tracker = trackProvenance(target, 'chat 7')
    tracker.record(answer('coop', 'tinfoil/glm-5.3'))
    tracker.record(answer('coop', 'tinfoil/glm-5.3'))
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0].join(' ')).toMatch(/chat 7.*tinfoil\/glm-5\.3/)
    warn.mockRestore()
    expect(tracker.served()).toMatchObject({ servedModel: 'tinfoil/glm-5.3', fellBack: false })
  })

  it('says nothing about the fallback’s own model — it was never the one asked for', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const tracker = trackProvenance(target, 'chat 7')
    tracker.record({ ...answer('coop', 'tinfoil/glm-5.3'), fellBack: true })
    expect(warn).not.toHaveBeenCalled()
    warn.mockRestore()
  })
})
