import { describe, it, expect, vi, afterEach } from 'vitest'
import type { ModelClient } from './modelClient.js'
import { fakeModelClient, outOfRoomTurn, rejectingModelClient, textTurn } from '../testutils/fakeModelClient.js'

/**
 * P5-75: the one place an SDK failure becomes a code.
 *
 * Ask, the filing suggestion and the link prune all classify here, so this is
 * where the codes are pinned down. The pair that matters most is `no-key`
 * against `refused`: they arrive as the same 401 and mean opposite things —
 * an unconfigured server against an account out of credit — and only the
 * presence of a key tells them apart.
 *
 * P16-5 added three more, and the same rule decides them: a code exists when
 * it changes what somebody does. A paused budget, an unavailable provider and
 * a timeout are all "ask again, elsewhere" (P16-6's fallback); a refused
 * request is not.
 */

const {
  callAssistant,
  failureReason,
  failureCode,
  failureOf,
  isAssistantError,
  NO_KEY_REASON,
  REFUSED_REASON,
  RATE_LIMITED_REASON,
  PROVIDER_BUDGET_REASON,
  OVERLOADED_REASON,
  PROVIDER_UNAVAILABLE_REASON,
  UNREACHABLE_REASON,
  TIMEOUT_REASON,
  hasApiKey,
} = await import('./assistantCall.js')
const { resetModelConfig } = await import('./modelConfig.js')

const KEY = process.env.ANTHROPIC_API_KEY

afterEach(() => {
  if (KEY === undefined) delete process.env.ANTHROPIC_API_KEY
  else process.env.ANTHROPIC_API_KEY = KEY
  delete process.env.ASSISTANT_MODEL
  delete process.env.ASSISTANT_MAX_TOKENS
  delete process.env.INFERENCE_COOP_API_KEY
  resetModelConfig()
})

function withKey(): void {
  process.env.ANTHROPIC_API_KEY = 'test-key-not-real'
}

function withoutKey(): void {
  delete process.env.ANTHROPIC_API_KEY
}

function sdkError(message: string, status?: number): Error {
  const err: any = new Error(message)
  if (status !== undefined) err.status = status
  return err
}

function ask(client: ModelClient) {
  return callAssistant({ label: 'test pass', system: 'be brief', user: 'hello', maxTokens: 50, client })
}

describe('failureReason', () => {
  it('treats an exhausted credit balance as a refused key, not a bad request (P5-75)', () => {
    const err = Object.assign(new Error('400 {"type":"error","error":{"type":"invalid_request_error","message":"Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits."}}'), { status: 400 })
    expect(failureOf(err)).toEqual({ reason: REFUSED_REASON, code: 'refused' })
    expect(failureOf(Object.assign(new Error('Payment Required'), { status: 402 })).code).toBe('refused')
  })

  it('tells a missing key apart from a refused one, which is the whole point', () => {
    withoutKey()
    expect(failureReason(sdkError('authentication_error', 401))).toBe(NO_KEY_REASON)
    withKey()
    expect(failureReason(sdkError('authentication_error', 401))).toBe(REFUSED_REASON)
    // 403 and a bare message with no status reach the same branch.
    expect(failureReason(sdkError('permission denied', 403))).toBe(REFUSED_REASON)
    expect(failureReason(sdkError('invalid x-api-key'))).toBe(REFUSED_REASON)
  })

  it('still says the other failures in words a reader can act on', () => {
    withKey()
    expect(failureReason(sdkError('rate_limit_error', 429))).toBe(RATE_LIMITED_REASON)
    expect(failureReason(sdkError('overloaded_error', 529))).toBe(OVERLOADED_REASON)
    expect(failureReason(sdkError('socket hang up: fetch failed'))).toBe(UNREACHABLE_REASON)
    expect(failureReason(sdkError('the request timed out'))).toBe(TIMEOUT_REASON)
    expect(failureReason(sdkError('something odd'))).toBe('something odd')
  })

  /**
   * P16-5: what a second provider fails with.
   *
   * The budget pause is the one shape in this phase nobody has seen — P16-0
   * could not provoke it, and the co-op's terms describe the behaviour and
   * not the wire. It is classified from a 4xx that names a budget, which is
   * why the test says so out loud rather than pretending to a measurement.
   */
  it('reads a paused budget as the provider’s, not as a bad key', () => {
    withKey()
    expect(failureReason(sdkError('401 Budget has been exceeded for this key', 401))).toBe(PROVIDER_BUDGET_REASON)
    expect(failureReason(sdkError('402 your monthly allowance is spent', 402))).toBe(PROVIDER_BUDGET_REASON)
    // Anthropic's own out-of-credit 400 keeps saying "fix the billing", which
    // is a different job from waiting for a cycle to turn over.
    expect(failureReason(sdkError('Your credit balance is too low. Please purchase credits.', 400))).toBe(REFUSED_REASON)
  })

  it('reads a 5xx and a dead socket as the provider being unavailable', () => {
    withKey()
    expect(failureReason(sdkError('500 Internal Server Error', 500))).toBe(PROVIDER_UNAVAILABLE_REASON)
    // By its status, even though the body says a word the 400 branch matches.
    expect(failureReason(sdkError('503 request exceeds capacity', 503))).toBe(PROVIDER_UNAVAILABLE_REASON)
    // How the OpenAI SDK words a dead socket, which node words differently.
    expect(failureReason(sdkError('Connection error.'))).toBe(UNREACHABLE_REASON)
  })
})

describe('failureCode', () => {
  it('maps every sentence with a code of its own, and nothing else', () => {
    expect(failureCode(NO_KEY_REASON)).toBe('no-key')
    expect(failureCode(REFUSED_REASON)).toBe('refused')
    expect(failureCode(RATE_LIMITED_REASON)).toBe('rate-limited')
    expect(failureCode('the request was refused: max_tokens too large')).toBe('model-error')
    expect(failureCode('anything at all')).toBe('model-error')
  })

  /**
   * P16-5: the three codes a fallback turns on.
   *
   * Overloaded and unreachable were `model-error` beside a refused request
   * until a second provider existed. They are the opposite kind of failure —
   * nothing about the request is wrong, and the same question asked of
   * another provider works — so P16-6 can only retry if they are told apart.
   */
  it('names the failures that are the provider’s and not the request’s', () => {
    expect(failureCode(PROVIDER_BUDGET_REASON)).toBe('provider-budget')
    expect(failureCode(OVERLOADED_REASON)).toBe('provider-unavailable')
    expect(failureCode(UNREACHABLE_REASON)).toBe('provider-unavailable')
    expect(failureCode(PROVIDER_UNAVAILABLE_REASON)).toBe('provider-unavailable')
    expect(failureCode(TIMEOUT_REASON)).toBe('timeout')
  })
})

describe('failureOf', () => {
  it('hands back the sentence we log and the code a client branches on', () => {
    withoutKey()
    expect(failureOf(sdkError('authentication_error', 401))).toEqual({ reason: NO_KEY_REASON, code: 'no-key' })
    withKey()
    expect(failureOf(sdkError('rate_limit_error', 429))).toEqual({ reason: RATE_LIMITED_REASON, code: 'rate-limited' })
  })
})

describe('callAssistant', () => {
  it('carries the code next to the sentence when the call fails', async () => {
    withKey()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const result = await ask(rejectingModelClient(sdkError('rate_limit_error', 429)).client)
    expect(isAssistantError(result)).toBe(true)
    expect(result).toMatchObject({ error: RATE_LIMITED_REASON, code: 'rate-limited' })
    warn.mockRestore()
  })

  it('calls an empty answer a model error, because a key that answers is configured', async () => {
    withKey()
    const result = await ask(fakeModelClient(textTurn('')).client)
    expect(result).toEqual({ error: 'the model answered with nothing', code: 'model-error' })
  })

  /**
   * P13-5's shape, at the single-shot seam: a reasoning model can spend its
   * whole output budget on the deliberation and emit no text at all. That is
   * a CAP problem, and it must read as the same `model-error` an empty answer
   * does — with `max_tokens` named in the log so a cap can be raised.
   */
  it('reads an answer that is only a deliberation as the same model error', async () => {
    withKey()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const result = await ask(fakeModelClient(outOfRoomTurn()).client)
    expect(result).toEqual({ error: 'the model answered with nothing', code: 'model-error' })
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('stopReason max_tokens'))
    warn.mockRestore()
  })

  it('says "no key" when nothing is configured, even though the SDK says 401', async () => {
    withoutKey()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const result = await ask(rejectingModelClient(sdkError('Could not resolve authentication method', 401)).client)
    expect(result).toMatchObject({ error: NO_KEY_REASON, code: 'no-key' })
    warn.mockRestore()
  })

  it('a usable answer carries no code at all, and says what it cost', async () => {
    withKey()
    const result = await ask(fakeModelClient(textTurn('{"ok": true}', { input: 900, output: 120, cacheRead: 800 })).client)
    expect(isAssistantError(result)).toBe(false)
    expect(result).toMatchObject({
      text: '{"ok": true}',
      stopReason: 'end',
      // P16-4 records this; nothing reads `cacheRead` yet, and it has to
      // survive the seam for that ticket to have anything to record.
      usage: { input: 900, output: 120, cacheRead: 800 },
    })
    expect((result as Record<string, unknown>).code).toBeUndefined()
  })

  it('sends the label-free request the pass asked for, and nothing else', async () => {
    withKey()
    const { client, calls } = fakeModelClient(textTurn('ok'))
    await callAssistant({ label: 'test pass', system: 'be brief', user: 'hello', maxTokens: 50, model: 'a-model', client })
    expect(calls).toEqual([
      { model: 'a-model', maxTokens: 50, system: 'be brief', messages: [{ role: 'user', text: 'hello' }] },
    ])
  })
})

/**
 * P16-6 — the single-shot passes ask the `assistant` route.
 *
 * They used to borrow Ask's model (`askModel()`), which meant moving Ask to a
 * cheaper model silently moved the annotator, the filing suggestion and the
 * link prune with it. One variable each now.
 */
describe('the assistant route', () => {
  it('asks what ASSISTANT_MODEL names, and reports it back as the model that answered', async () => {
    withKey()
    process.env.ASSISTANT_MODEL = 'claude-haiku-4-5'
    const { client, calls } = fakeModelClient(textTurn('ok'))
    const answer = await callAssistant({ label: 'test pass', system: 'be brief', user: 'hello', maxTokens: 50, client })
    expect(calls[0].model).toBe('claude-haiku-4-5')
    expect(isAssistantError(answer)).toBe(false)
    expect((answer as { model: string }).model).toBe('claude-haiku-4-5')
  })

  it('defaults to Sonnet and takes the route’s cap when a pass names none', async () => {
    withKey()
    const { client, calls } = fakeModelClient(textTurn('ok'))
    await callAssistant({ label: 'test pass', system: 'be brief', user: 'hello', client })
    expect(calls[0]).toMatchObject({ model: 'claude-sonnet-5', maxTokens: 1_500 })
    process.env.ASSISTANT_MAX_TOKENS = '3000'
    await callAssistant({ label: 'test pass', system: 'be brief', user: 'hello', client })
    expect(calls[1].maxTokens).toBe(3_000)
  })

  it('strips the provider prefix before it reaches the wire', async () => {
    withKey()
    const { client, calls } = fakeModelClient(textTurn('ok'))
    await callAssistant({
      label: 'test pass',
      system: 'be brief',
      user: 'hello',
      maxTokens: 50,
      model: 'coop:tinfoil/glm-5.3',
      client,
    })
    expect(calls[0].model).toBe('tinfoil/glm-5.3')
  })

  it('asks about the route’s provider, not about Anthropic, when a pass checks for a key', () => {
    withKey()
    expect(hasApiKey()).toBe(true)
    withoutKey()
    expect(hasApiKey()).toBe(false)
    // A server with every route on the co-op has no ANTHROPIC_API_KEY and is
    // correctly configured; the old reading skipped every pass on it.
    process.env.ASSISTANT_MODEL = 'coop:tinfoil/glm-5.3'
    expect(hasApiKey()).toBe(false)
    process.env.INFERENCE_COOP_API_KEY = 'coop-key-not-real'
    expect(hasApiKey()).toBe(true)
  })
})
