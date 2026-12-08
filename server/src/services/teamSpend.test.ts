import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
  _resetTeamSpend,
  addTeamSpend,
  dayStartMs,
  formatUsd,
  getTeamBudgetUsd,
  isTeamSpendSeeded,
  seedTeamSpend,
  teamBudgetMessage,
  teamSpendTodayUsd,
} from './teamSpend.js'

beforeEach(() => {
  _resetTeamSpend()
  delete process.env.DAILY_TEAM_BUDGET_USD
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('the team ceiling', () => {
  it('defaults to $5 and reads DAILY_TEAM_BUDGET_USD, ignoring junk', () => {
    expect(getTeamBudgetUsd()).toBe(5)
    process.env.DAILY_TEAM_BUDGET_USD = '7.5'
    expect(getTeamBudgetUsd()).toBe(7.5)
    process.env.DAILY_TEAM_BUDGET_USD = '-1'
    expect(getTeamBudgetUsd()).toBe(5)
    process.env.DAILY_TEAM_BUDGET_USD = 'lots'
    expect(getTeamBudgetUsd()).toBe(5)
  })

  it('reads the sentence Nick wrote, with the figure as dollars', () => {
    expect(teamBudgetMessage()).toBe('The team has hit $5 in daily spend. Please contact Nick to increase the budget.')
    expect(teamBudgetMessage(7.5)).toBe('The team has hit $7.50 in daily spend. Please contact Nick to increase the budget.')
    expect(formatUsd(12)).toBe('$12')
    expect(formatUsd(0.333)).toBe('$0.33')
  })
})

describe('the day\'s counter', () => {
  it('adds priced requests and ignores nothing-values', () => {
    addTeamSpend(0.04)
    addTeamSpend(0.01)
    addTeamSpend(NaN)
    addTeamSpend(-1)
    expect(teamSpendTodayUsd()).toBeCloseTo(0.05, 6)
  })

  it('rolls over at UTC midnight, unseeded again', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-08T23:59:00Z'))
    _resetTeamSpend()
    await seedTeamSpend(async () => 4)
    addTeamSpend(0.5)
    expect(teamSpendTodayUsd()).toBeCloseTo(4.5, 6)
    expect(isTeamSpendSeeded()).toBe(true)

    vi.setSystemTime(new Date('2026-12-09T00:00:30Z'))
    expect(teamSpendTodayUsd()).toBe(0)
    expect(isTeamSpendSeeded()).toBe(false)
  })

  it('dayStartMs is the UTC midnight that opens the day', () => {
    expect(new Date(dayStartMs('2026-12-08')).toISOString()).toBe('2026-12-08T00:00:00.000Z')
  })
})

describe('seeding from the ledger', () => {
  it('seeds once per day, with the day\'s opening timestamp, and shares one query between concurrent callers', async () => {
    const sum = vi.fn(async (_since: number) => 2.25)
    await Promise.all([seedTeamSpend(sum), seedTeamSpend(sum), seedTeamSpend(sum)])
    await seedTeamSpend(sum)
    expect(sum).toHaveBeenCalledTimes(1)
    expect(sum.mock.calls[0][0]).toBe(dayStartMs())
    expect(teamSpendTodayUsd()).toBeCloseTo(2.25, 6)
    expect(isTeamSpendSeeded()).toBe(true)
  })

  it('fails open when the ledger cannot answer, warning once, and counts from then on', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const broken = vi.fn(async () => {
      throw new Error('ledger down')
    })
    await seedTeamSpend(broken)
    expect(isTeamSpendSeeded()).toBe(true)
    expect(teamSpendTodayUsd()).toBe(0)
    addTeamSpend(0.1)
    expect(teamSpendTodayUsd()).toBeCloseTo(0.1, 6)
    _resetTeamSpend()
    // A second failure in the same process does not warn again — but a reset
    // (new process) does; the warning is per process, as the reset models.
    expect(warn).toHaveBeenCalledTimes(1)
  })
})
