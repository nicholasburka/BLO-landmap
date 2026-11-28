import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fixture from '../testutils/fixtures/search/brave-heirs.json' with { type: 'json' }
import { isForbiddenHostname, literalIp } from './hostGuard.js'
import {
  createBraveSearchBackend,
  searchWeb,
  clearSearchCache,
  isBraveSearchConfigured,
  SearchBackendError,
  type SearchBackend,
  type SearchResult,
} from './webSearch.js'

process.env.SESSION_HMAC_SECRET = process.env.SESSION_HMAC_SECRET || 'test-secret-0123456789abcdef0123456789abcdef'
// No DATABASE_URL → usageStore's in-memory path, so the metering tests below
// can read it back through getDailyAggregates without a database.
delete process.env.DATABASE_URL

const { _resetMemory, getDailyAggregates } = await import('./usageStore.js')

/**
 * `web_search` on Brave, behind `SearchBackend` (P16-7).
 *
 * Split in two, matching the two things that can go wrong independently:
 *  - `createBraveSearchBackend` turns Brave's documented HTTP response into
 *    our `SearchResult[]` — tested against a response recorded from Brave on
 *    2026-11-27 (see the fixture's "source"/"recordedAt" fields).
 *  - `searchWeb` is backend-agnostic: cache, dedupe, host filter, cap and
 *    metering, tested against a trivial fake `SearchBackend` so those cases
 *    don't also have to go through Brave's wire format.
 */

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

async function searchQueryCount(): Promise<number> {
  const daily = await getDailyAggregates(1)
  return daily.reduce((sum, day) => sum + day.searchQueries, 0)
}

beforeEach(() => {
  clearSearchCache()
  _resetMemory()
})

describe('createBraveSearchBackend', () => {
  it('normalises a recorded Brave response', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(fixture))
    const backend = createBraveSearchBackend({ apiKey: 'test-key', fetchImpl })
    const results = await backend.search({ query: 'heirs property relending program', count: 8 })

    expect(results.length).toBeGreaterThan(0)
    // The first result carries both `age` ("May 19, 2026") and `page_age`
    // (ISO); the ISO one wins.
    expect(results[0]).toEqual({
      title: "Heirs' Property Relending Program (HPRP) | Farmers.gov",
      url: 'https://www.farmers.gov/working-with-us/heirs-property-eligibility/relending',
      snippet: expect.stringContaining('Heirs'),
      source: 'www.farmers.gov',
      publishedAt: '2026-05-19T14:53:59',
    })
    // The eCFR result carries neither date field; the normaliser leaves it out
    // rather than inventing one.
    const ecfr = results.find(r => r.url.includes('ecfr.gov'))
    expect(ecfr).toBeDefined()
    expect(ecfr?.publishedAt).toBeUndefined()
    // Every normalised result carries the four required fields.
    for (const r of results) {
      expect(r.title, r.url).toBeTruthy()
      expect(r.url).toBeTruthy()
      expect(r.snippet, r.url).toBeTruthy()
      expect(r.source, r.url).toBeTruthy()
    }
  })

  it('requests Brave with the documented headers, q, count, country and search_lang', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ web: { results: [] } }))
    const backend = createBraveSearchBackend({ apiKey: 'super-secret-key', fetchImpl })
    await backend.search({ query: 'flood risk', count: 5 })

    expect(fetchImpl).toHaveBeenCalledTimes(1)
    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit]
    const parsed = new URL(url)
    expect(parsed.origin + parsed.pathname).toBe('https://api.search.brave.com/res/v1/web/search')
    expect(parsed.searchParams.get('q')).toBe('flood risk')
    expect(parsed.searchParams.get('count')).toBe('5')
    expect(parsed.searchParams.get('country')).toBe('US')
    expect(parsed.searchParams.get('search_lang')).toBe('en')
    const headers = new Headers(init.headers)
    expect(headers.get('Accept')).toBe('application/json')
    expect(headers.get('X-Subscription-Token')).toBe('super-secret-key')
  })

  it('folds `site` into Brave\'s q as a site: operator', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ web: { results: [] } }))
    const backend = createBraveSearchBackend({ apiKey: 'k', fetchImpl })
    await backend.search({ query: 'flood maps', count: 4, site: 'epa.gov' })
    const url = new URL(fetchImpl.mock.calls[0][0] as string)
    expect(url.searchParams.get('q')).toBe('site:epa.gov flood maps')
  })

  it.each([
    ['day', 'pd'],
    ['week', 'pw'],
    ['month', 'pm'],
    ['year', 'py'],
  ] as const)('maps freshness %s to Brave\'s %s', async (freshness, code) => {
    const fetchImpl = vi.fn(async () => jsonResponse({ web: { results: [] } }))
    const backend = createBraveSearchBackend({ apiKey: 'k', fetchImpl })
    await backend.search({ query: 'x', count: 3, freshness })
    const url = new URL(fetchImpl.mock.calls[0][0] as string)
    expect(url.searchParams.get('freshness')).toBe(code)
  })

  it('omits freshness entirely when not asked for', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ web: { results: [] } }))
    const backend = createBraveSearchBackend({ apiKey: 'k', fetchImpl })
    await backend.search({ query: 'x', count: 3 })
    const url = new URL(fetchImpl.mock.calls[0][0] as string)
    expect(url.searchParams.has('freshness')).toBe(false)
  })

  it('throws a reader-safe message with the status on a non-2xx response (e.g. 429)', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ error: 'rate limited' }, 429))
    const backend = createBraveSearchBackend({ apiKey: 'super-secret-key', fetchImpl })
    const failure = await backend.search({ query: 'x', count: 3 }).catch(e => e)
    expect(failure).toBeInstanceOf(SearchBackendError)
    expect(failure.status).toBe(429)
    expect(failure.message).toContain('429')
    expect(failure.message).not.toContain('super-secret-key')
    expect(failure.message).not.toContain('api.search.brave.com')
  })

  it('times out rather than hang on a server that never answers', async () => {
    vi.useFakeTimers()
    try {
      // Mirrors Brave itself: rejects with an AbortError once the signal
      // it was given fires, otherwise never settles.
      const neverResolving = vi.fn((_url: string, init?: RequestInit) => {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const err = new DOMException('The operation was aborted.', 'AbortError')
            reject(err)
          })
        })
      }) as unknown as typeof fetch
      const backend = createBraveSearchBackend({ apiKey: 'k', fetchImpl: neverResolving, timeoutMs: 8000 })

      const pending = backend.search({ query: 'slow', count: 3 })
      const assertion = expect(pending).rejects.toMatchObject({ status: 504 })
      await vi.advanceTimersByTimeAsync(8000)
      await assertion
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('searchWeb', () => {
  it('acceptance: returns ≤8 results from the fixture, none with a private or literal-IP host, each with title/url/snippet/source', async () => {
    const backend = createBraveSearchBackend({ apiKey: 'k', fetchImpl: async () => jsonResponse(fixture) })
    const results = await searchWeb(backend, { query: 'heirs property relending program', count: 8 })

    expect(results.length).toBeLessThanOrEqual(8)
    expect(results.length).toBeGreaterThan(0)
    for (const r of results) {
      expect(r.title).toBeTruthy()
      expect(r.url).toBeTruthy()
      expect(r.snippet).toBeTruthy()
      expect(r.source).toBeTruthy()
      const hostname = new URL(r.url).hostname
      expect(isForbiddenHostname(hostname)).toBe(false)
      expect(literalIp(hostname)).toBeNull()
    }
  })

  it('dedupes by url', async () => {
    const one: SearchResult = { title: 'a', url: 'https://example.gov/a', snippet: 's', source: 'example.gov' }
    const backend: SearchBackend = { search: async () => [one, { ...one }, { ...one, url: 'https://example.gov/b' }] }
    const results = await searchWeb(backend, { query: 'dup test', count: 8 })
    expect(results.map(r => r.url)).toEqual(['https://example.gov/a', 'https://example.gov/b'])
  })

  it('drops forbidden hostnames and literal-IP hosts, keeping ordinary ones', async () => {
    const results: SearchResult[] = [
      { title: 'ok', url: 'https://example.gov/a', snippet: 's', source: 'example.gov' },
      { title: 'bad-forbidden-suffix', url: 'http://db.internal/secret', snippet: 's', source: 'db.internal' },
      { title: 'bad-literal-ip-private', url: 'http://169.254.169.254/latest/meta-data', snippet: 's', source: '169.254.169.254' },
      { title: 'bad-literal-ip-public', url: 'http://8.8.8.8/', snippet: 's', source: '8.8.8.8' },
      { title: 'bad-localhost', url: 'http://localhost:8080/', snippet: 's', source: 'localhost' },
    ]
    const backend: SearchBackend = { search: async () => results }
    const got = await searchWeb(backend, { query: 'ssrf test', count: 8 })
    expect(got.map(r => r.url)).toEqual(['https://example.gov/a'])
  })

  it('caps at 8 results', async () => {
    const many: SearchResult[] = Array.from({ length: 12 }, (_, i) => ({
      title: `t${i}`,
      url: `https://example.gov/${i}`,
      snippet: 's',
      source: 'example.gov',
    }))
    const backend: SearchBackend = { search: async () => many }
    const got = await searchWeb(backend, { query: 'cap test', count: 8 })
    expect(got).toHaveLength(8)
    expect(got.map(r => r.url)).toEqual(many.slice(0, 8).map(r => r.url))
  })

  it('serves a repeat query from cache: the backend runs once and the meter counts once', async () => {
    const search = vi.fn(async () => [{ title: 't', url: 'https://example.gov/x', snippet: 's', source: 'example.gov' }])
    const backend: SearchBackend = { search }

    await searchWeb(backend, { query: 'heirs property relending program', count: 8 })
    await searchWeb(backend, { query: 'heirs property relending program', count: 8 })

    expect(search).toHaveBeenCalledTimes(1)
    expect(await searchQueryCount()).toBe(1)
  })

  it('normalises the cache key: whitespace and case do not bust it', async () => {
    const search = vi.fn(async () => [{ title: 't', url: 'https://example.gov/x', snippet: 's', source: 'example.gov' }])
    const backend: SearchBackend = { search }

    await searchWeb(backend, { query: '  Heirs   Property  ', count: 8 })
    await searchWeb(backend, { query: 'heirs property', count: 8 })

    expect(search).toHaveBeenCalledTimes(1)
  })

  it('treats a different count, freshness or site as a different query', async () => {
    const search = vi.fn(async () => [{ title: 't', url: 'https://example.gov/x', snippet: 's', source: 'example.gov' }])
    const backend: SearchBackend = { search }

    await searchWeb(backend, { query: 'heirs property', count: 8 })
    await searchWeb(backend, { query: 'heirs property', count: 5 })
    await searchWeb(backend, { query: 'heirs property', count: 8, freshness: 'month' })
    await searchWeb(backend, { query: 'heirs property', count: 8, site: 'usda.gov' })

    expect(search).toHaveBeenCalledTimes(4)
  })

  it('does not call the meter on a cache hit', async () => {
    const backend: SearchBackend = {
      search: async () => [{ title: 't', url: 'https://example.gov/x', snippet: 's', source: 'example.gov' }],
    }
    await searchWeb(backend, { query: 'metered once', count: 8 })
    expect(await searchQueryCount()).toBe(1)
    await searchWeb(backend, { query: 'metered once', count: 8 })
    expect(await searchQueryCount()).toBe(1) // still 1 — the hit did not meter again
  })

  it('still meters a failed call (the backend was still asked)', async () => {
    const backend: SearchBackend = {
      search: async () => {
        throw new SearchBackendError('Web search failed (status 500).', 500)
      },
    }
    await expect(searchWeb(backend, { query: 'failing query', count: 8 })).rejects.toThrow('status 500')
    expect(await searchQueryCount()).toBe(1)
  })
})

describe('isBraveSearchConfigured', () => {
  const original = process.env.BRAVE_SEARCH_API_KEY

  afterEach(() => {
    if (original === undefined) delete process.env.BRAVE_SEARCH_API_KEY
    else process.env.BRAVE_SEARCH_API_KEY = original
  })

  it('is false when BRAVE_SEARCH_API_KEY is unset', () => {
    delete process.env.BRAVE_SEARCH_API_KEY
    expect(isBraveSearchConfigured()).toBe(false)
  })

  it('is true when BRAVE_SEARCH_API_KEY is set', () => {
    process.env.BRAVE_SEARCH_API_KEY = 'a-key'
    expect(isBraveSearchConfigured()).toBe(true)
  })
})
