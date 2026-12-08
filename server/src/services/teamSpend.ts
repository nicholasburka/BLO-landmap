/**
 * The team's spend today, in dollars — what the daily TEAM ceiling reads.
 *
 * The token caps in `middleware/budget.ts` guard the public map's spend and a
 * logged-in user is exempt from them (2026-12-08). This is the ceiling that
 * applies to the team instead, and it is in dollars because that is the unit
 * Nick set it in ("limit it to maybe $5 before saying …"): every priced
 * request the ledger records with `tier: 'internal'` adds its `costUsd`
 * here, and the gate refuses the next request once the day's total has
 * reached `DAILY_TEAM_BUDGET_USD` (default 5).
 *
 * The counter lives in memory for speed and is SEEDED once per UTC day from
 * the ledger's own rows (`usageStore.sumInternalCostUsdSince`), so a restart
 * mid-day does not hand the team a fresh $5. Nothing is reserved up front —
 * the request that crosses the line completes, the next one is refused — so
 * a burst of concurrent requests can overshoot by a few cents. Seeding
 * failures fail OPEN: the ledger must never be the thing that blocks the
 * team, and the count then starts from this process's own records.
 *
 * Days roll over at UTC midnight, the same convention as the token caps.
 */

const DEFAULT_DAILY_TEAM_BUDGET_USD = 5

interface TeamDay {
  day: string
  usd: number
  seeded: boolean
}

function dayKey(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10)
}

/** Epoch ms of the UTC midnight that opens `day`. */
export function dayStartMs(day: string = dayKey()): number {
  return Date.parse(`${day}T00:00:00Z`)
}

let state: TeamDay = { day: dayKey(), usd: 0, seeded: false }
let seeding: Promise<void> | null = null
let seedWarned = false

function rollover(): void {
  const today = dayKey()
  if (state.day !== today) {
    state = { day: today, usd: 0, seeded: false }
    seeding = null
  }
}

function parsePositiveFloat(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback
  const parsed = Number.parseFloat(raw)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}

/** `DAILY_TEAM_BUDGET_USD`, read on every call so a Railway variable change
 *  needs a restart and nothing else. */
export function getTeamBudgetUsd(): number {
  return parsePositiveFloat(process.env.DAILY_TEAM_BUDGET_USD, DEFAULT_DAILY_TEAM_BUDGET_USD)
}

/** Add one priced request's cost. Called by the usage ledger for every
 *  `tier: 'internal'` row that carries a cost. */
export function addTeamSpend(usd: number): void {
  rollover()
  if (Number.isFinite(usd) && usd > 0) state.usd += usd
}

export function teamSpendTodayUsd(): number {
  rollover()
  return state.usd
}

/** Whether today's counter has been seeded from the ledger yet. */
export function isTeamSpendSeeded(): boolean {
  rollover()
  return state.seeded
}

/**
 * Seed today's counter from the ledger, once per day. `sum` is handed the
 * day's opening timestamp and answers the dollars recorded since; concurrent
 * callers share one seeding. A failing `sum` marks the day seeded anyway
 * (fail open) and warns once.
 */
export function seedTeamSpend(sum: (sinceMs: number) => Promise<number>): Promise<void> {
  rollover()
  if (state.seeded) return Promise.resolve()
  if (seeding) return seeding
  const day = state.day
  seeding = sum(dayStartMs(day))
    .then(usd => {
      // The day can have rolled over while the query ran; a stale answer
      // must not seed the new day.
      rollover()
      if (state.day !== day || state.seeded) return
      if (Number.isFinite(usd) && usd > 0) state.usd += usd
      state.seeded = true
    })
    .catch(err => {
      if (!seedWarned) {
        seedWarned = true
        console.warn('[budget] team spend could not be seeded from the ledger; counting from now:', err instanceof Error ? err.message : err)
      }
      rollover()
      if (state.day === day) state.seeded = true
    })
    .finally(() => {
      seeding = null
    })
  return seeding
}

/** "$5", "$7.50" — whole dollars stay whole. */
export function formatUsd(usd: number): string {
  return Number.isInteger(usd) ? `$${usd}` : `$${usd.toFixed(2)}`
}

/** The sentence a refused team member reads, verbatim from Nick (2026-12-08). */
export function teamBudgetMessage(budget: number = getTeamBudgetUsd()): string {
  return `The team has hit ${formatUsd(budget)} in daily spend. Please contact Nick to increase the budget.`
}

/** Tests only. */
export function _resetTeamSpend(): void {
  state = { day: dayKey(), usd: 0, seeded: false }
  seeding = null
  seedWarned = false
}
