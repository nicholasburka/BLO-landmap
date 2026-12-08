import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import type { Request, Response, NextFunction } from 'express'

/** Budget module keeps day-scoped counters in module state, so each test
 *  imports a fresh copy. */
async function freshBudget() {
  vi.resetModules()
  return await import('./budget.js')
}

function mockReqRes(body: unknown = {}, authTier?: string) {
  const req = { body, ip: '203.0.113.7', socket: { remoteAddress: '203.0.113.7' } } as unknown as Request
  const res = {
    locals: authTier ? { authTier } : {},
    statusCode: 0,
    payload: undefined as unknown,
    status(code: number) {
      this.statusCode = code
      return this
    },
    json(payload: unknown) {
      this.payload = payload
      return this
    },
  }
  const next = vi.fn() as unknown as NextFunction
  return { req, res: res as unknown as Response & typeof res, next }
}

const savedEnv = { ...process.env }
beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  process.env = { ...savedEnv }
  vi.restoreAllMocks()
})

describe('estimateRequestTokens', () => {
  it('charges ~chars/4 plus the output ceiling', async () => {
    const { estimateRequestTokens } = await freshBudget()
    const body = { messages: 'x'.repeat(4000) }
    const estimate = estimateRequestTokens(body, 2048)
    expect(estimate).toBeGreaterThan(1000 + 2048)
    expect(estimate).toBeLessThan(1100 + 2048)
  })
})

describe('maxOutputTokensEstimate (P16-4)', () => {
  it('equals the largest route cap today — library_chat’s 4,000', async () => {
    const { maxOutputTokensEstimate } = await freshBudget()
    expect(maxOutputTokensEstimate()).toBe(4_000)
  })

  it('moves when a route is configured with a bigger cap than any route has today', async () => {
    process.env.PUBLIC_CHAT_MAX_TOKENS = '9000'
    const { maxOutputTokensEstimate } = await freshBudget()
    expect(maxOutputTokensEstimate()).toBe(9_000)
  })

  it('tracks whichever route is biggest, not just library_chat', async () => {
    // Shrink library_chat below every other route's default — the biggest
    // cap is now public_chat's 2,048, and the estimate must follow THAT,
    // not stay pinned to library_chat just because it usually wins.
    process.env.LIBRARY_CHAT_MAX_TOKENS = '1000'
    const { maxOutputTokensEstimate } = await freshBudget()
    expect(maxOutputTokensEstimate()).toBe(2_048)
  })
})

describe('reserve / settle', () => {
  it('reservation counts against the caps and settles down to actuals', async () => {
    const budget = await freshBudget()
    budget.reserveUsage('1.2.3.4', 10_000)
    expect(budget.getUsageSnapshot().totalTokens).toBe(10_000)
    budget.settleReservation('1.2.3.4', 10_000, 1_500)
    expect(budget.getUsageSnapshot().totalTokens).toBe(1_500)
  })

  it('a failed call releases the whole reservation', async () => {
    const budget = await freshBudget()
    budget.reserveUsage('1.2.3.4', 8_000)
    budget.settleReservation('1.2.3.4', 8_000, 0)
    expect(budget.getUsageSnapshot().totalTokens).toBe(0)
  })
})

describe('dailyBudgetMiddleware', () => {
  it('rejects a request whose own estimate exceeds the per-IP cap', async () => {
    process.env.DAILY_BUDGET_TOKENS_PER_IP = '1000'
    const { dailyBudgetMiddleware } = await freshBudget()
    const { req, res, next } = mockReqRes({ big: 'y'.repeat(20_000) })
    dailyBudgetMiddleware(req, res, next)
    expect(next).not.toHaveBeenCalled()
    expect(res.statusCode).toBe(503)
    expect((res.payload as { code: string }).code).toBe('daily_budget_exceeded_per_ip')
  })

  it('reserves the estimate so concurrent requests cannot all slip under the cap', async () => {
    // Each tiny request reserves ~4004 tokens (the output ceiling dominates —
    // library_chat's 4,000-token cap, P16-4's maxOutputTokensEstimate());
    // a 4100 cap admits one reservation but not two.
    process.env.DAILY_BUDGET_TOKENS = '4100'
    const budget = await freshBudget()
    const first = mockReqRes({ q: 'hello' })
    budget.dailyBudgetMiddleware(first.req, first.res, first.next)
    expect(first.next).toHaveBeenCalled()
    expect(first.res.locals.budgetReservation as number).toBeGreaterThan(4000)
    // Second identical request: cap already consumed by the reservation.
    const second = mockReqRes({ q: 'hello' })
    budget.dailyBudgetMiddleware(second.req, second.res, second.next)
    expect(second.next).not.toHaveBeenCalled()
    expect(second.res.statusCode).toBe(503)
  })

  it('staging tier bypasses the caps with no reservation', async () => {
    process.env.DAILY_BUDGET_TOKENS = '1'
    const { dailyBudgetMiddleware } = await freshBudget()
    const { req, res, next } = mockReqRes({ q: 'hello' }, 'staging')
    dailyBudgetMiddleware(req, res, next)
    expect(next).toHaveBeenCalled()
    expect(res.locals.budgetReservation).toBe(0)
  })

  /** The logged-in path is async: it seeds the team counter from the ledger
   *  before deciding, so these settle it before asserting. */
  const settled = () => new Promise(resolve => setImmediate(resolve))

  it('a logged-in library user bypasses both token caps with no reservation', async () => {
    process.env.DAILY_BUDGET_TOKENS = '1'
    process.env.DAILY_BUDGET_TOKENS_PER_IP = '1'
    const { dailyBudgetMiddleware } = await freshBudget()
    const { req, res, next } = mockReqRes({ q: 'hello' })
    res.locals.internalUser = { id: 'u1', username: 'maria', role: 'member' }
    dailyBudgetMiddleware(req, res, next)
    await settled()
    expect(next).toHaveBeenCalled()
    expect(res.statusCode).toBe(0)
    expect(res.locals.budgetReservation).toBe(0)
  })

  it('refuses a logged-in user with Nick\'s sentence once the team has spent the day\'s dollars', async () => {
    process.env.DAILY_TEAM_BUDGET_USD = '5'
    const { dailyBudgetMiddleware } = await freshBudget()
    const { addTeamSpend } = await import('../services/teamSpend.js')
    addTeamSpend(4.99)
    const under = mockReqRes({ q: 'hello' })
    under.res.locals.internalUser = { id: 'u1', username: 'maria', role: 'member' }
    dailyBudgetMiddleware(under.req, under.res, under.next)
    await settled()
    expect(under.next).toHaveBeenCalled()

    addTeamSpend(0.01)
    const over = mockReqRes({ q: 'hello' })
    over.res.locals.internalUser = { id: 'u1', username: 'maria', role: 'member' }
    dailyBudgetMiddleware(over.req, over.res, over.next)
    await settled()
    expect(over.next).not.toHaveBeenCalled()
    expect(over.res.statusCode).toBe(503)
    expect(over.res.payload).toEqual({
      error: 'The team has hit $5 in daily spend. Please contact Nick to increase the budget.',
      code: 'team_budget_exceeded',
    })
    // The team ceiling never touches an anonymous visitor.
    const anon = mockReqRes({ q: 'hello' })
    dailyBudgetMiddleware(anon.req, anon.res, anon.next)
    expect(anon.next).toHaveBeenCalled()
    delete process.env.DAILY_TEAM_BUDGET_USD
  })

  it('reports the team\'s spend and ceiling in the usage snapshot', async () => {
    const { getUsageSnapshot } = await freshBudget()
    const { addTeamSpend } = await import('../services/teamSpend.js')
    addTeamSpend(1.23456)
    expect(getUsageSnapshot()).toMatchObject({ teamSpendUsd: 1.2346, teamBudgetUsd: 5 })
  })

  it('BUDGET_BYPASS works outside production', async () => {
    process.env.BUDGET_BYPASS = 'true'
    delete process.env.NODE_ENV
    process.env.DAILY_BUDGET_TOKENS = '1'
    const { dailyBudgetMiddleware } = await freshBudget()
    const { req, res, next } = mockReqRes({ q: 'hello' })
    dailyBudgetMiddleware(req, res, next)
    expect(next).toHaveBeenCalled()
  })

  it('BUDGET_BYPASS is ignored when NODE_ENV=production', async () => {
    process.env.BUDGET_BYPASS = 'true'
    process.env.NODE_ENV = 'production'
    process.env.DAILY_BUDGET_TOKENS = '1'
    const { dailyBudgetMiddleware } = await freshBudget()
    const { req, res, next } = mockReqRes({ q: 'hello' })
    dailyBudgetMiddleware(req, res, next)
    expect(next).not.toHaveBeenCalled()
    expect(res.statusCode).toBe(503)
  })
})
