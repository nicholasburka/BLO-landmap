import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import request from 'supertest'

/**
 * POST /api/query (the public map's one-shot layer-selection call).
 *
 * P16-4: this suite exists to pin what `recordUsage` is told about the model
 * that answered — `model`, `provider` and `costUsd` — the same thing
 * `chat.test.ts` pins for `/api/chat`. Everything else about the route
 * (prompt parsing, layer sanitising) already has coverage via `haiku.test.ts`
 * and is not re-tested here.
 */

process.env.SESSION_HMAC_SECRET =
  process.env.SESSION_HMAC_SECRET || 'test-secret-0123456789abcdef0123456789abcdef'

const { mockComplete } = vi.hoisted(() => ({ mockComplete: vi.fn() }))
vi.mock('../services/providers/anthropic.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../services/providers/anthropic.js')>()
  return { ...actual, anthropicModelClient: () => ({ complete: mockComplete }) }
})

const { createApp } = await import('../app.js')
const { createToken } = await import('../middleware/auth.js')
const { textTurn } = await import('../testutils/fakeModelClient.js')
const { getRecent, _resetMemory } = await import('../services/usageStore.js')

const JSON_ANSWER = JSON.stringify({ layers: [], explanation: 'Query processed.' })

describe('POST /api/query', () => {
  const app = createApp()
  let ipSuffix = 0

  beforeEach(() => {
    mockComplete.mockReset()
    _resetMemory()
    process.env.DAILY_BUDGET_TOKENS = '10000000'
    process.env.DAILY_BUDGET_TOKENS_PER_IP = '10000000'
  })

  afterEach(() => {
    delete process.env.DAILY_BUDGET_TOKENS
    delete process.env.DAILY_BUDGET_TOKENS_PER_IP
  })

  function post(body: unknown) {
    return request(app)
      .post('/api/query')
      .set('Authorization', `Bearer ${createToken()}`)
      .set('X-Forwarded-For', `10.98.1.${++ipSuffix}`)
      .send(body)
  }

  it('records the SERVED model/provider and its costUsd, not merely the configured target (P16-4b)', async () => {
    // public_chat's configured default is claude-haiku-4-5 — the fake
    // answers as claude-sonnet-5 instead (what a fallback round would look
    // like), and the recorded row must say so, not the configured target.
    mockComplete.mockResolvedValue({
      ...textTurn(JSON_ANSWER, { input: 1_000_000, output: 0 }),
      model: 'claude-sonnet-5',
      provider: 'anthropic',
    })
    const res = await post({ prompt: 'rank counties by homeownership' })
    expect(res.status).toBe(200)

    const [row] = await getRecent(1)
    expect(row.model).toBe('claude-sonnet-5')
    expect(row.provider).toBe('anthropic')
    expect(row.costUsd).toBeCloseTo(2, 10) // $2/MTok in, 1,000,000 input tokens
  })

  it('rejects an anonymous request (no Bearer token)', async () => {
    const res = await request(app).post('/api/query').send({ prompt: 'hi' })
    expect(res.status).toBe(401)
    expect(mockComplete).not.toHaveBeenCalled()
  })
})
