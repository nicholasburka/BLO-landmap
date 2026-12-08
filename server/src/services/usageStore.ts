import { createHash } from 'crypto'
import { addTeamSpend } from './teamSpend.js'
import type { Pool as PgPool } from 'pg'
import { pgSslConfig } from './pgSsl.js'

/**
 * Usage recording + querying for the internal dashboard.
 *
 * Durability is optional:
 *   - DATABASE_URL set  → Postgres. Survives redeploys; full history.
 *   - DATABASE_URL unset → in-memory ring buffer. Works out of the box for
 *     dev and no-DB deploys, but only holds data since the last restart.
 *
 * Every record is also emitted as one structured JSON line to stdout, so the
 * host log viewer is useful even without querying the store. Raw IPs are
 * never stored — only a salted hash — matching the rest of the server's
 * privacy-conscious logging.
 */

export interface UsageEntry {
  ts: number
  path: string
  status: number
  durationMs: number
  inputTokens: number
  outputTokens: number
  tier: string
  themes: string[]
  ipHash: string
  /** P16-7: Brave queries this entry's request made. Optional so every
   *  existing call site (routes/chat.ts, routes/geocode.ts, routes/query.ts,
   *  routes/libraryAsk.ts, routes/libraryChat.ts) keeps compiling untouched
   *  — they simply meter zero. Defaults to 0 wherever it is read. */
  searchQueries?: number
  /** Which model actually answered, and who serves it (P16-4). Absent for a
   *  request with no model at all — `routes/geocode.ts` has none, and its
   *  row's model fields stay null rather than a guess. */
  model?: string
  provider?: string
  /** Tokens served from the provider's prompt cache, and tokens the model
   *  spent deliberating before it wrote anything — both already counted
   *  inside `outputTokens`/`inputTokens` where that provider bills them
   *  there, and broken out here because a token spent on either is not a
   *  token spent writing the answer (P16-0 findings). */
  cacheReadTokens?: number
  reasoningTokens?: number
  /** What this call cost at list price (`modelPrices.ts`), or `null` for a
   *  model the price table does not know. `null`, never `0` — a model with
   *  no price is a gap in the table, not a free call. Absent entirely for a
   *  row with no model (geocode). */
  costUsd?: number | null
}

export interface DailyAggregate {
  day: string
  requests: number
  inputTokens: number
  outputTokens: number
  totalTokens: number
  chat: number
  query: number
  uniqueIps: number
  searchQueries: number
  /** Tokens served from a prompt cache / spent on deliberation, summed
   *  across the day's rows (P16-4). 0 when no row reported either. */
  cacheReadTokens: number
  reasoningTokens: number
  /** Sum of the day's `costUsd` — unpriced rows contribute nothing, so a day
   *  mixing priced and unpriced rows still shows a real (if partial) total.
   *  `null` only when EVERY row that day was unpriced, never `0`. */
  costUsd: number | null
}

export interface ThemeCount {
  theme: string
  count: number
}

/** Requests, tokens and cost by provider, over the window (P16-4) — a flat
 *  list like `ThemeCount`, not per-day. Rows with no provider (geocode) are
 *  excluded rather than counted under a blank label. */
export interface ProviderBreakdown {
  provider: string
  requests: number
  tokens: number
  /** `null` only when every one of this provider's rows was unpriced. */
  costUsd: number | null
}

export interface RecentEntry {
  ts: number
  path: string
  status: number
  durationMs: number
  totalTokens: number
  tier: string
  themes: string[]
  model?: string
  provider?: string
  costUsd?: number | null
}

const MEMORY_CAP = 20_000

let memory: UsageEntry[] = []
let pool: PgPool | null = null
let pgReady: Promise<void> | null = null

function ipSalt(): string {
  return process.env.SESSION_HMAC_SECRET || 'blo-usage-salt'
}

/** One-way, salted hash so a raw client IP is never persisted or logged. */
export function hashIp(ip: string): string {
  return createHash('sha256').update(`${ipSalt()}:${ip}`).digest('hex').slice(0, 16)
}

export function persistenceMode(): 'postgres' | 'memory' {
  return pool ? 'postgres' : 'memory'
}

/** Initialize the store. Call once at boot. Falls back to in-memory (and
 *  logs why) if DATABASE_URL is absent or the DB is unreachable.
 *
 *  `injectedPool` is a test seam only (mirrors `initLibraryDb`'s) — it lets
 *  the search-metering round-trip test run the real DDL and INSERT against
 *  pg-mem instead of a live Postgres. */
export async function initUsageStore(injectedPool?: PgPool): Promise<void> {
  if (!injectedPool && !process.env.DATABASE_URL) {
    console.log('[usage] DATABASE_URL not set — using in-memory store (no history across restarts).')
    return
  }
  try {
    if (injectedPool) {
      pool = injectedPool
    } else {
      const url = process.env.DATABASE_URL as string
      const { Pool } = await import('pg')
      pool = new Pool({
        connectionString: url,
        // Managed Postgres (Neon/Railway/Render/Supabase) requires TLS; the
        // certificate is verified unless the operator opts out — see
        // services/pgSsl.ts. Same DATABASE_URL as the library store.
        ssl: pgSslConfig(url),
        max: 4,
      })
    }
    pgReady = pool
      .query(
        `CREATE TABLE IF NOT EXISTS usage_events (
           id           BIGSERIAL PRIMARY KEY,
           ts           TIMESTAMPTZ  NOT NULL,
           path         TEXT         NOT NULL,
           status       INTEGER      NOT NULL,
           duration_ms  INTEGER      NOT NULL,
           input_tokens INTEGER      NOT NULL,
           output_tokens INTEGER     NOT NULL,
           tier         TEXT         NOT NULL,
           themes       TEXT[]       NOT NULL DEFAULT '{}',
           ip_hash      TEXT         NOT NULL
         );
         ALTER TABLE usage_events ADD COLUMN IF NOT EXISTS search_queries INTEGER NOT NULL DEFAULT 0;
         ALTER TABLE usage_events ADD COLUMN IF NOT EXISTS model TEXT;
         ALTER TABLE usage_events ADD COLUMN IF NOT EXISTS provider TEXT;
         ALTER TABLE usage_events ADD COLUMN IF NOT EXISTS cache_read_tokens INTEGER;
         ALTER TABLE usage_events ADD COLUMN IF NOT EXISTS reasoning_tokens INTEGER;
         ALTER TABLE usage_events ADD COLUMN IF NOT EXISTS cost_usd NUMERIC(10,6);
         CREATE INDEX IF NOT EXISTS usage_events_ts_idx ON usage_events (ts);`,
      )
      .then(() => {
        console.log('[usage] Postgres store ready.')
      })
    await pgReady
  } catch (err: any) {
    console.error('[usage] Failed to init Postgres, falling back to in-memory:', err?.message || err)
    pool = null
  }
}

/** Fire-and-forget record of one billable request. Never throws into the
 *  request path — a logging failure must not fail a user's query. */
export function recordUsage(entry: UsageEntry): void {
  // The team's daily dollar ceiling counts every priced internal request
  // (services/teamSpend.ts) — fed here so no route can forget to.
  if (entry.tier === 'internal' && entry.costUsd != null) addTeamSpend(entry.costUsd)

  // Structured line to stdout regardless of persistence backend.
  console.log(
    JSON.stringify({
      t: 'usage',
      ts: new Date(entry.ts).toISOString(),
      path: entry.path,
      status: entry.status,
      ms: entry.durationMs,
      in: entry.inputTokens,
      out: entry.outputTokens,
      total: entry.inputTokens + entry.outputTokens,
      tier: entry.tier,
      themes: entry.themes,
      ip: entry.ipHash,
      search: entry.searchQueries ?? 0,
      model: entry.model ?? null,
      provider: entry.provider ?? null,
      cost: entry.costUsd ?? null,
    }),
  )

  if (pool) {
    pool
      .query(
        `INSERT INTO usage_events
           (ts, path, status, duration_ms, input_tokens, output_tokens, tier, themes, ip_hash, search_queries,
            model, provider, cache_read_tokens, reasoning_tokens, cost_usd)
         VALUES (to_timestamp($1 / 1000.0), $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
        [
          entry.ts,
          entry.path,
          entry.status,
          entry.durationMs,
          entry.inputTokens,
          entry.outputTokens,
          entry.tier,
          entry.themes,
          entry.ipHash,
          entry.searchQueries ?? 0,
          entry.model ?? null,
          entry.provider ?? null,
          entry.cacheReadTokens ?? null,
          entry.reasoningTokens ?? null,
          entry.costUsd ?? null,
        ],
      )
      .catch(err => console.error('[usage] insert failed:', err?.message || err))
    return
  }

  memory.push(entry)
  if (memory.length > MEMORY_CAP) memory = memory.slice(-MEMORY_CAP)
}

/**
 * Dollars the ledger holds for `tier: 'internal'` rows since `sinceMs` — the
 * team ceiling's seed after a restart (services/teamSpend.ts). Unpriced rows
 * contribute nothing, as in `DailyAggregate.costUsd`.
 */
export async function sumInternalCostUsdSince(sinceMs: number): Promise<number> {
  if (pool) {
    const { rows } = await pool.query<{ usd: string | number | null }>(
      `SELECT COALESCE(SUM(cost_usd), 0) AS usd
         FROM usage_events
        WHERE tier = 'internal' AND ts >= to_timestamp($1 / 1000.0)`,
      [sinceMs],
    )
    const usd = Number(rows[0]?.usd ?? 0)
    return Number.isFinite(usd) ? usd : 0
  }
  let usd = 0
  for (const e of memory) {
    if (e.tier === 'internal' && e.ts >= sinceMs && e.costUsd != null) usd += e.costUsd
  }
  return usd
}

function dayKey(ts: number): string {
  return new Date(ts).toISOString().slice(0, 10)
}

// ---- In-memory aggregation (used when no DATABASE_URL) --------------------

function memoryDaily(sinceTs: number): DailyAggregate[] {
  const byDay = new Map<string, DailyAggregate & { _ips: Set<string>; _costSum: number; _pricedCount: number }>()
  for (const e of memory) {
    if (e.ts < sinceTs) continue
    const day = dayKey(e.ts)
    let agg = byDay.get(day)
    if (!agg) {
      agg = {
        day,
        requests: 0,
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        chat: 0,
        query: 0,
        uniqueIps: 0,
        searchQueries: 0,
        cacheReadTokens: 0,
        reasoningTokens: 0,
        costUsd: null,
        _ips: new Set(),
        _costSum: 0,
        _pricedCount: 0,
      }
      byDay.set(day, agg)
    }
    agg.requests += 1
    agg.inputTokens += e.inputTokens
    agg.outputTokens += e.outputTokens
    agg.totalTokens += e.inputTokens + e.outputTokens
    if (e.path === '/api/chat') agg.chat += 1
    else if (e.path === '/api/query') agg.query += 1
    agg.searchQueries += e.searchQueries ?? 0
    agg.cacheReadTokens += e.cacheReadTokens ?? 0
    agg.reasoningTokens += e.reasoningTokens ?? 0
    if (e.costUsd != null) {
      agg._costSum += e.costUsd
      agg._pricedCount += 1
    }
    agg._ips.add(e.ipHash)
  }
  return [...byDay.values()]
    .map(({ _ips, _costSum, _pricedCount, ...rest }) => ({
      ...rest,
      uniqueIps: _ips.size,
      costUsd: _pricedCount > 0 ? _costSum : null,
    }))
    .sort((a, b) => a.day.localeCompare(b.day))
}

/** Requests/tokens/cost by provider, over the whole window — the in-memory
 *  twin of `pgProviderBreakdown`. Rows with no provider (geocode) never open
 *  a bucket, so there is no blank-labelled row to filter back out. */
function memoryProviderBreakdown(sinceTs: number): ProviderBreakdown[] {
  const byProvider = new Map<string, { requests: number; tokens: number; costSum: number; pricedCount: number }>()
  for (const e of memory) {
    if (e.ts < sinceTs || !e.provider) continue
    let agg = byProvider.get(e.provider)
    if (!agg) {
      agg = { requests: 0, tokens: 0, costSum: 0, pricedCount: 0 }
      byProvider.set(e.provider, agg)
    }
    agg.requests += 1
    agg.tokens += e.inputTokens + e.outputTokens
    if (e.costUsd != null) {
      agg.costSum += e.costUsd
      agg.pricedCount += 1
    }
  }
  return [...byProvider.entries()]
    .map(([provider, agg]) => ({
      provider,
      requests: agg.requests,
      tokens: agg.tokens,
      costUsd: agg.pricedCount > 0 ? agg.costSum : null,
    }))
    .sort((a, b) => b.tokens - a.tokens)
}

function memoryThemes(sinceTs: number): ThemeCount[] {
  const counts = new Map<string, number>()
  for (const e of memory) {
    if (e.ts < sinceTs) continue
    for (const theme of e.themes) counts.set(theme, (counts.get(theme) || 0) + 1)
  }
  return [...counts.entries()]
    .map(([theme, count]) => ({ theme, count }))
    .sort((a, b) => b.count - a.count)
}

function memoryRecent(limit: number): RecentEntry[] {
  return memory
    .slice(-limit)
    .reverse()
    .map(e => ({
      ts: e.ts,
      path: e.path,
      status: e.status,
      durationMs: e.durationMs,
      totalTokens: e.inputTokens + e.outputTokens,
      tier: e.tier,
      themes: e.themes,
      model: e.model,
      provider: e.provider,
      costUsd: e.costUsd ?? null,
    }))
}

// ---- Postgres aggregation -------------------------------------------------

/** NUMERIC columns come back from `pg` as strings (it never assumes a
 *  decimal fits in a JS float) — and `NULL` comes back as `null`, which
 *  `Number()` would turn into `0`, exactly the "unpriced reads as free"
 *  bug `costUsd` exists to prevent. Checked first, parsed second. */
function toNumberOrNull(raw: unknown): number | null {
  return raw === null || raw === undefined ? null : Number(raw)
}

async function pgDaily(sinceTs: number): Promise<DailyAggregate[]> {
  const { rows } = await pool!.query(
    `SELECT to_char(date_trunc('day', ts), 'YYYY-MM-DD') AS day,
            COUNT(*)::int                                AS requests,
            COALESCE(SUM(input_tokens),0)::int           AS input_tokens,
            COALESCE(SUM(output_tokens),0)::int          AS output_tokens,
            COALESCE(SUM(input_tokens + output_tokens),0)::int AS total_tokens,
            COUNT(*) FILTER (WHERE path = '/api/chat')::int    AS chat,
            COUNT(*) FILTER (WHERE path = '/api/query')::int   AS query,
            COUNT(DISTINCT ip_hash)::int                 AS unique_ips,
            COALESCE(SUM(search_queries),0)::int         AS search_queries,
            COALESCE(SUM(cache_read_tokens),0)::int      AS cache_read_tokens,
            COALESCE(SUM(reasoning_tokens),0)::int       AS reasoning_tokens,
            CASE WHEN COUNT(cost_usd) = 0 THEN NULL ELSE SUM(cost_usd) END AS cost_usd
       FROM usage_events
      WHERE ts >= to_timestamp($1 / 1000.0)
      GROUP BY 1
      ORDER BY 1`,
    [sinceTs],
  )
  return rows.map(r => ({
    day: r.day,
    requests: r.requests,
    inputTokens: r.input_tokens,
    outputTokens: r.output_tokens,
    totalTokens: r.total_tokens,
    chat: r.chat,
    query: r.query,
    uniqueIps: r.unique_ips,
    searchQueries: r.search_queries,
    cacheReadTokens: r.cache_read_tokens,
    reasoningTokens: r.reasoning_tokens,
    costUsd: toNumberOrNull(r.cost_usd),
  }))
}

async function pgProviderBreakdown(sinceTs: number): Promise<ProviderBreakdown[]> {
  const { rows } = await pool!.query(
    `SELECT provider,
            COUNT(*)::int                                      AS requests,
            COALESCE(SUM(input_tokens + output_tokens),0)::int AS tokens,
            CASE WHEN COUNT(cost_usd) = 0 THEN NULL ELSE SUM(cost_usd) END AS cost_usd
       FROM usage_events
      WHERE ts >= to_timestamp($1 / 1000.0) AND provider IS NOT NULL
      GROUP BY provider
      ORDER BY tokens DESC`,
    [sinceTs],
  )
  return rows.map(r => ({
    provider: r.provider,
    requests: r.requests,
    tokens: r.tokens,
    costUsd: toNumberOrNull(r.cost_usd),
  }))
}

async function pgThemes(sinceTs: number): Promise<ThemeCount[]> {
  const { rows } = await pool!.query(
    `SELECT theme, COUNT(*)::int AS count
       FROM usage_events, unnest(themes) AS theme
      WHERE ts >= to_timestamp($1 / 1000.0)
      GROUP BY theme
      ORDER BY count DESC`,
    [sinceTs],
  )
  return rows.map(r => ({ theme: r.theme, count: r.count }))
}

async function pgRecent(limit: number): Promise<RecentEntry[]> {
  const { rows } = await pool!.query(
    `SELECT (EXTRACT(EPOCH FROM ts) * 1000)::bigint AS ts, path, status,
            duration_ms, (input_tokens + output_tokens) AS total_tokens, tier, themes,
            model, provider, cost_usd
       FROM usage_events
      ORDER BY ts DESC
      LIMIT $1`,
    [limit],
  )
  return rows.map(r => ({
    ts: Number(r.ts),
    path: r.path,
    status: r.status,
    durationMs: r.duration_ms,
    totalTokens: Number(r.total_tokens),
    tier: r.tier,
    themes: r.themes ?? [],
    model: r.model ?? undefined,
    provider: r.provider ?? undefined,
    costUsd: toNumberOrNull(r.cost_usd),
  }))
}

export async function getDailyAggregates(days: number): Promise<DailyAggregate[]> {
  const sinceTs = Date.now() - days * 24 * 60 * 60 * 1000
  return pool ? pgDaily(sinceTs) : memoryDaily(sinceTs)
}

export async function getThemeCounts(days: number): Promise<ThemeCount[]> {
  const sinceTs = Date.now() - days * 24 * 60 * 60 * 1000
  return pool ? pgThemes(sinceTs) : memoryThemes(sinceTs)
}

export async function getProviderBreakdown(days: number): Promise<ProviderBreakdown[]> {
  const sinceTs = Date.now() - days * 24 * 60 * 60 * 1000
  return pool ? pgProviderBreakdown(sinceTs) : memoryProviderBreakdown(sinceTs)
}

export async function getRecent(limit: number): Promise<RecentEntry[]> {
  return pool ? pgRecent(limit) : memoryRecent(limit)
}

/** Test-only: reset the in-memory buffer between cases. */
export function _resetMemory(): void {
  memory = []
}

/** Test hook: drop back to the in-memory store between cases that boot a
 *  pg-mem pool via `initUsageStore(injectedPool)`. Mirrors `closeLibraryDb`. */
export async function closeUsageStore(): Promise<void> {
  const p = pool
  pool = null
  pgReady = null
  await p?.end().catch(() => {})
}
