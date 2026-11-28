import { describe, it, expect, vi, afterEach } from 'vitest'

/**
 * `web_search`'s presence in `MCP_TOOLS` and its handler's own glue (P16-7).
 *
 * A separate file from `mcpToolsDates.test.ts` on purpose: everything here
 * turns on `BRAVE_SEARCH_API_KEY`, which is read once when `MCP_TOOLS` is
 * built — `vi.resetModules()` + a fresh dynamic import is what makes "table
 * built with the key unset" and "built with it set" two different worlds
 * within one test file, matching the table-build-time gate `mcpTools.ts`
 * uses (mirroring `chatTools({map:false})`'s parameter, keyed on env instead).
 *
 * `createBraveSearchBackend`'s own HTTP normalisation, and `searchWeb`'s
 * cache/dedupe/host-filter/cap, are covered in `webSearch.test.ts`; this file
 * is only the wiring: does the tool exist when it should, does it refuse
 * before touching the network when it should, does a backend failure reach
 * the model as a reader-safe message.
 */

const ORIGINAL_KEY = process.env.BRAVE_SEARCH_API_KEY

function fakeFetchReturning(body: unknown, status = 200): typeof fetch {
  return vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch
}

afterEach(() => {
  if (ORIGINAL_KEY === undefined) delete process.env.BRAVE_SEARCH_API_KEY
  else process.env.BRAVE_SEARCH_API_KEY = ORIGINAL_KEY
  vi.unstubAllGlobals()
  vi.resetModules()
})

describe('MCP_TOOLS gate', () => {
  it('is absent without BRAVE_SEARCH_API_KEY', async () => {
    delete process.env.BRAVE_SEARCH_API_KEY
    vi.resetModules()
    const { MCP_TOOLS } = await import('./mcpTools.js')
    expect(MCP_TOOLS.some(t => t.name === 'web_search')).toBe(false)
  })

  it('is present, read-only and open-world, with the key set', async () => {
    process.env.BRAVE_SEARCH_API_KEY = 'test-key'
    vi.resetModules()
    const { MCP_TOOLS } = await import('./mcpTools.js')
    const tool = MCP_TOOLS.find(t => t.name === 'web_search')
    expect(tool).toBeDefined()
    expect(tool?.openWorld).toBe(true)
    expect(tool?.write).toBeFalsy() // read-only: no write scope, no confirmation
    expect(tool?.description.length).toBeGreaterThan(40)
    expect(tool?.description).toContain('fetch_page')
  })
})

describe('webSearchTool handler', () => {
  it('refuses when BRAVE_SEARCH_API_KEY is unset, even called directly', async () => {
    delete process.env.BRAVE_SEARCH_API_KEY
    vi.resetModules()
    const { webSearchTool } = await import('./mcpTools.js')
    await expect(webSearchTool({ query: 'heirs property relending program' }, {} as any)).rejects.toThrow(/not configured/)
  })

  it('refuses a query shorter than 3 characters without touching the network', async () => {
    process.env.BRAVE_SEARCH_API_KEY = 'test-key'
    vi.resetModules()
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    const { webSearchTool } = await import('./mcpTools.js')
    await expect(webSearchTool({ query: 'ab' }, {} as any)).rejects.toThrow(/at least 3/)
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('returns normalised results on success, with a default count', async () => {
    process.env.BRAVE_SEARCH_API_KEY = 'test-key'
    vi.resetModules()
    vi.stubGlobal(
      'fetch',
      fakeFetchReturning({
        web: {
          results: [
            { title: 'Heirs Property', url: 'https://example.gov/a', description: 'desc', meta_url: { hostname: 'example.gov' } },
          ],
        },
      }),
    )
    const { webSearchTool } = await import('./mcpTools.js')
    const out = (await webSearchTool({ query: 'heirs property relending program' }, {} as any)) as { results: unknown[] }
    expect(out.results).toEqual([{ title: 'Heirs Property', url: 'https://example.gov/a', snippet: 'desc', source: 'example.gov' }])
  })

  it('surfaces a backend failure as a reader-safe McpToolError (not the generic fallback)', async () => {
    process.env.BRAVE_SEARCH_API_KEY = 'test-key'
    vi.resetModules()
    vi.stubGlobal('fetch', fakeFetchReturning({ error: 'rate limited' }, 429))
    const { webSearchTool, McpToolError } = await import('./mcpTools.js')
    const failure = await webSearchTool({ query: 'heirs property relending program' }, {} as any).catch(e => e)
    expect(failure).toBeInstanceOf(McpToolError)
    expect(failure.message).toContain('429')
  })

  it('ignores an invalid freshness value rather than passing it through', async () => {
    process.env.BRAVE_SEARCH_API_KEY = 'test-key'
    vi.resetModules()
    const fetchSpy = fakeFetchReturning({ web: { results: [] } })
    vi.stubGlobal('fetch', fetchSpy)
    const { webSearchTool } = await import('./mcpTools.js')
    await webSearchTool({ query: 'heirs property relending program', freshness: 'decade' }, {} as any)
    const url = new URL((fetchSpy as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0] as string)
    expect(url.searchParams.has('freshness')).toBe(false)
  })
})
