import { describe, it, expect, beforeEach, vi } from 'vitest'
import { newDb, DataType } from 'pg-mem'
import type { Pool as PgPool } from 'pg'

process.env.SESSION_HMAC_SECRET = 'test-secret-0123456789abcdef0123456789abcdef'
// No DATABASE_URL → in-memory path.

const store = await import('./usageStore.js')

// pg-mem implements very few native functions — usageStore's queries lean on
// Postgres's to_timestamp(double precision), so the round-trip test below
// registers the one piece of it that matters here: epoch milliseconds / 1000
// in, a timestamp out.
function memPool(): PgPool {
  const db = newDb({ noAstCoverageCheck: true })
  db.public.registerFunction({
    name: 'to_timestamp',
    args: [DataType.float],
    returns: DataType.timestamptz,
    implementation: (epochSeconds: number) => new Date(epochSeconds * 1000),
  })
  const { Pool } = db.adapters.createPg()
  return new Pool() as unknown as PgPool
}

// Shared fixture timestamp: noon UTC *yesterday*, computed from Date.now().
// Relative (not hardcoded) so the aggregate tests can't silently expire out
// of the rolling 30-day window; one shared value so every default-ts entry
// lands on the same day bucket; noon keeps it clear of midnight boundaries
// in any timezone.
const BASE_TS = new Date().setUTCHours(12, 0, 0, 0) - 24 * 3600 * 1000

function entry(over: Partial<import('./usageStore.js').UsageEntry> = {}) {
  return {
    ts: BASE_TS,
    path: '/api/chat',
    status: 200,
    durationMs: 900,
    inputTokens: 800,
    outputTokens: 200,
    tier: 'normal',
    themes: ['housing'],
    ipHash: 'abc123',
    ...over,
  }
}

beforeEach(() => {
  store._resetMemory()
  vi.spyOn(console, 'log').mockImplementation(() => {})
})

describe('the team\'s daily spend (services/teamSpend.ts)', () => {
  it('is fed by every priced internal record, and by nothing else', async () => {
    const team = await import('./teamSpend.js')
    team._resetTeamSpend()
    store.recordUsage(entry({ ts: Date.now(), tier: 'internal', model: 'claude-sonnet-5', costUsd: 0.04 }))
    store.recordUsage(entry({ ts: Date.now(), tier: 'internal', costUsd: null }))
    store.recordUsage(entry({ ts: Date.now(), tier: 'normal', model: 'claude-haiku-4-5', costUsd: 0.5 }))
    expect(team.teamSpendTodayUsd()).toBeCloseTo(0.04, 6)
    team._resetTeamSpend()
  })

  it('sums the day\'s priced internal rows for the seed — memory and Postgres alike', async () => {
    const team = await import('./teamSpend.js')
    const since = team.dayStartMs()
    const now = Math.max(Date.now(), since + 1000)
    store.recordUsage(entry({ ts: now, tier: 'internal', costUsd: 0.04 }))
    store.recordUsage(entry({ ts: now, tier: 'internal', costUsd: 0.06 }))
    store.recordUsage(entry({ ts: now, tier: 'internal', costUsd: null }))
    store.recordUsage(entry({ ts: now, tier: 'normal', costUsd: 1 }))
    store.recordUsage(entry({ ts: since - 60_000, tier: 'internal', costUsd: 9 }))
    expect(await store.sumInternalCostUsdSince(since)).toBeCloseTo(0.1, 6)

    await store.initUsageStore(memPool())
    try {
      store.recordUsage(entry({ ts: now, tier: 'internal', costUsd: 0.25 }))
      store.recordUsage(entry({ ts: now, tier: 'normal', costUsd: 1 }))
      store.recordUsage(entry({ ts: since - 60_000, tier: 'internal', costUsd: 9 }))
      await new Promise(resolve => setTimeout(resolve, 20))
      expect(await store.sumInternalCostUsdSince(since)).toBeCloseTo(0.25, 6)
    } finally {
      await store.closeUsageStore()
      store._resetMemory()
      team._resetTeamSpend()
    }
  })
})

describe('persistence mode', () => {
  it('is memory without DATABASE_URL', () => {
    expect(store.persistenceMode()).toBe('memory')
  })
})

describe('hashIp', () => {
  it('is deterministic and never returns the raw ip', () => {
    const h = store.hashIp('203.0.113.7')
    expect(h).toBe(store.hashIp('203.0.113.7'))
    expect(h).not.toContain('203.0.113.7')
    expect(h).toHaveLength(16)
  })
  it('differs by ip', () => {
    expect(store.hashIp('1.1.1.1')).not.toBe(store.hashIp('2.2.2.2'))
  })
})

describe('daily aggregation', () => {
  it('sums tokens and requests per day and splits by path', async () => {
    store.recordUsage(entry({ path: '/api/chat', inputTokens: 800, outputTokens: 200 }))
    store.recordUsage(entry({ path: '/api/query', inputTokens: 100, outputTokens: 50 }))
    const daily = await store.getDailyAggregates(30)
    expect(daily).toHaveLength(1)
    expect(daily[0].requests).toBe(2)
    expect(daily[0].totalTokens).toBe(800 + 200 + 100 + 50)
    expect(daily[0].chat).toBe(1)
    expect(daily[0].query).toBe(1)
  })

  it('counts unique ips', async () => {
    store.recordUsage(entry({ ipHash: 'a' }))
    store.recordUsage(entry({ ipHash: 'a' }))
    store.recordUsage(entry({ ipHash: 'b' }))
    const daily = await store.getDailyAggregates(30)
    expect(daily[0].uniqueIps).toBe(2)
  })

  it('excludes entries outside the window', async () => {
    store.recordUsage(entry({ ts: Date.now() })) // today
    store.recordUsage(entry({ ts: Date.now() - 40 * 24 * 3600 * 1000 })) // 40 days ago
    const daily = await store.getDailyAggregates(7)
    expect(daily).toHaveLength(1)
  })
})

describe('search query metering (P16-7)', () => {
  it('sums search queries per day, defaulting to 0 when an entry carries none', async () => {
    store.recordUsage(entry({ path: 'tool:web_search', inputTokens: 0, outputTokens: 0, searchQueries: 1 }))
    store.recordUsage(entry({ path: 'tool:web_search', inputTokens: 0, outputTokens: 0, searchQueries: 1 }))
    store.recordUsage(entry({ path: '/api/chat' })) // no searchQueries at all
    const daily = await store.getDailyAggregates(30)
    expect(daily).toHaveLength(1)
    expect(daily[0].searchQueries).toBe(2)
  })

  it('round-trips the search_queries column through Postgres (pg-mem)', async () => {
    const pool = memPool()
    await store.initUsageStore(pool)
    try {
      expect(store.persistenceMode()).toBe('postgres')
      store.recordUsage(entry({ path: 'tool:web_search', inputTokens: 0, outputTokens: 0, searchQueries: 1 }))
      store.recordUsage(entry({ path: '/api/chat', searchQueries: 0 }))
      // recordUsage's INSERT is fire-and-forget; give its promise a turn.
      await new Promise(resolve => setTimeout(resolve, 0))
      // Asked of the pool directly, not through getDailyAggregates: pg-mem's
      // query planner throws on this file's pre-existing COUNT(DISTINCT …)
      // alongside other aggregates (a pg-mem bug, unrelated to this column —
      // reproduces identically with search_queries removed from the SELECT).
      // What P16-7 owns is the column itself surviving the real DDL and INSERT,
      // which this proves without depending on that unrelated bug being fixed.
      const { rows } = await pool.query('SELECT path, search_queries FROM usage_events ORDER BY id')
      expect(rows.map((r: any) => [r.path, r.search_queries])).toEqual([
        ['tool:web_search', 1],
        ['/api/chat', 0],
      ])
    } finally {
      await store.closeUsageStore()
    }
  })
})

describe('cost, model and provider (P16-4)', () => {
  it('sums cacheReadTokens and reasoningTokens per day, defaulting to 0 when an entry carries none', async () => {
    store.recordUsage(entry({ cacheReadTokens: 8_000, reasoningTokens: 500 }))
    store.recordUsage(entry({})) // no cacheReadTokens/reasoningTokens at all
    const daily = await store.getDailyAggregates(30)
    expect(daily).toHaveLength(1)
    expect(daily[0].cacheReadTokens).toBe(8_000)
    expect(daily[0].reasoningTokens).toBe(500)
  })

  it('sums costUsd per day across a mix of priced and unpriced rows', async () => {
    store.recordUsage(entry({ model: 'claude-sonnet-5', provider: 'anthropic', costUsd: 0.1116 }))
    store.recordUsage(entry({ model: 'claude-sonnet-5', provider: 'anthropic', costUsd: 0.05 }))
    store.recordUsage(entry({ model: 'some-unpriced-model', provider: 'coop', costUsd: null }))
    const daily = await store.getDailyAggregates(30)
    expect(daily).toHaveLength(1)
    // Unpriced rows contribute nothing, but do not blank out the known total.
    expect(daily[0].costUsd).toBeCloseTo(0.1616, 10)
  })

  it('is null for a day whose every row was unpriced — never 0', async () => {
    store.recordUsage(entry({ model: 'some-unpriced-model', provider: 'coop', costUsd: null }))
    store.recordUsage(entry({ path: '/api/query' })) // no model at all (e.g. a geocode-shaped row)
    const daily = await store.getDailyAggregates(30)
    expect(daily).toHaveLength(1)
    expect(daily[0].costUsd).toBeNull()
  })

  it('round-trips model, provider, cache_read_tokens, reasoning_tokens and cost_usd through Postgres (pg-mem)', async () => {
    const pool = memPool()
    await store.initUsageStore(pool)
    try {
      expect(store.persistenceMode()).toBe('postgres')
      store.recordUsage(
        entry({
          model: 'claude-sonnet-5',
          provider: 'anthropic',
          cacheReadTokens: 8_000,
          reasoningTokens: 0,
          costUsd: 0.1116,
        }),
      )
      store.recordUsage(entry({ path: '/api/query' })) // no model fields at all
      await new Promise(resolve => setTimeout(resolve, 0))
      // Direct SELECT, same reason as the search_queries test above: pg-mem's
      // query planner chokes on this file's pre-existing COUNT(DISTINCT …)
      // alongside other aggregates in one GROUP BY, unrelated to these columns.
      const { rows } = await pool.query(
        'SELECT model, provider, cache_read_tokens, reasoning_tokens, cost_usd FROM usage_events ORDER BY id',
      )
      expect(rows[0].model).toBe('claude-sonnet-5')
      expect(rows[0].provider).toBe('anthropic')
      expect(rows[0].cache_read_tokens).toBe(8_000)
      expect(rows[0].reasoning_tokens).toBe(0)
      expect(Number(rows[0].cost_usd)).toBeCloseTo(0.1116, 6)
      expect(rows[1].model).toBeNull()
      expect(rows[1].provider).toBeNull()
      expect(rows[1].cost_usd).toBeNull()
    } finally {
      await store.closeUsageStore()
    }
  })

  describe('getProviderBreakdown', () => {
    it('groups requests, tokens and cost by provider, excluding rows with no provider', async () => {
      store.recordUsage(
        entry({ model: 'claude-sonnet-5', provider: 'anthropic', inputTokens: 800, outputTokens: 200, costUsd: 0.1 }),
      )
      store.recordUsage(
        entry({ model: 'claude-haiku-4-5', provider: 'anthropic', inputTokens: 100, outputTokens: 50, costUsd: 0.01 }),
      )
      store.recordUsage(
        entry({ model: 'tinfoil/glm-5.3', provider: 'coop', inputTokens: 500, outputTokens: 100, costUsd: null }),
      )
      store.recordUsage(entry({ path: '/api/query' })) // no provider — excluded
      const breakdown = await store.getProviderBreakdown(30)
      const anthropic = breakdown.find(b => b.provider === 'anthropic')
      const coop = breakdown.find(b => b.provider === 'coop')
      expect(anthropic).toMatchObject({ requests: 2, tokens: 800 + 200 + 100 + 50 })
      expect(anthropic?.costUsd).toBeCloseTo(0.11, 10)
      expect(coop).toMatchObject({ requests: 1, tokens: 500 + 100, costUsd: null })
      expect(breakdown.find(b => b.provider === undefined)).toBeUndefined()
    })
  })
})

describe('recent rows carry model, provider and costUsd (P16-4)', () => {
  it('surfaces model, provider and costUsd on each recent row, null when unpriced', async () => {
    store.recordUsage(entry({ ts: 1000, model: 'claude-sonnet-5', provider: 'anthropic', costUsd: 0.1116 }))
    store.recordUsage(entry({ ts: 2000, model: 'some-unpriced-model', provider: 'coop', costUsd: null }))
    const recent = await store.getRecent(10)
    expect(recent[0]).toMatchObject({ model: 'some-unpriced-model', provider: 'coop', costUsd: null })
    expect(recent[1]).toMatchObject({ model: 'claude-sonnet-5', provider: 'anthropic', costUsd: 0.1116 })
  })
})

describe('themes', () => {
  it('counts theme occurrences, sorted desc', async () => {
    store.recordUsage(entry({ ts: Date.now(), themes: ['housing', 'affordable'] }))
    store.recordUsage(entry({ ts: Date.now(), themes: ['housing'] }))
    const themes = await store.getThemeCounts(30)
    expect(themes[0]).toEqual({ theme: 'housing', count: 2 })
    expect(themes.find(t => t.theme === 'affordable')?.count).toBe(1)
  })
})

describe('recent', () => {
  it('returns newest first with total tokens', async () => {
    store.recordUsage(entry({ ts: 1000, inputTokens: 10, outputTokens: 5 }))
    store.recordUsage(entry({ ts: 2000, inputTokens: 20, outputTokens: 5 }))
    const recent = await store.getRecent(10)
    expect(recent[0].ts).toBe(2000)
    expect(recent[0].totalTokens).toBe(25)
  })

  it('respects the limit', async () => {
    for (let i = 0; i < 5; i++) store.recordUsage(entry({ ts: 1000 + i }))
    expect(await store.getRecent(3)).toHaveLength(3)
  })
})
