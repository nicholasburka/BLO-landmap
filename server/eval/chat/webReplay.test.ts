import './evalEnv.js'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import dnsModule from 'node:dns'

import { clearSearchCache } from '../../src/services/webSearch.js'
import { webSearchTool } from '../../src/services/mcpTools.js'
import { fetchPage } from '../../src/services/webFetch.js'
import { FETCH_PAGE_TOOL } from '../../src/services/webFetch.js'
import { inspectUrl } from '../../src/services/linkInspect.js'
import type { McpToolContext } from '../../src/services/mcpTools.js'
import {
  BRAVE_SEARCH_PREFIX,
  STUB_ADDRESS,
  installFixtureFetch,
  listPageFixtures,
  listSearchFixtures,
  searchResultUrls,
  type InstalledFixtureFetch,
} from './fixtures.js'

/**
 * The recorded web, and the one property it rests on (P16-11).
 *
 * `installFixtureFetch()` replaces the GLOBAL `fetch` at run time, long after
 * `webSearch.ts` and `webFetch.ts` have been imported. That only works
 * because neither of them captures `fetch` at module load:
 *
 *  - `createBraveSearchBackend` defaults `fetchImpl` in its own parameter
 *    list, which runs when it is CALLED — and `webSearchTool` calls it once
 *    per invocation;
 *  - `fetchPage` reads `options.fetcher ?? fetch` per call.
 *
 * Both are one edit away from being hoisted to module scope, and the day that
 * happens the eval would start reaching the real web with nothing failing to
 * say so. So the property is pinned here rather than assumed: **this file is
 * the test the lazy-fetch seam would have needed**, and it passes today
 * without any change to `src/`.
 *
 * The other half is the refusal. An eval must not be able to touch the web by
 * accident, so every URL without a recording throws a sentence naming it —
 * through `web_search`, through `fetch_page`, and through the nested model
 * call inside `inspect_link`, which is the one tool in the corpus that would
 * otherwise spend money in the middle of a free run.
 */

const CTX: McpToolContext = { user: { id: -1, username: 'eval', role: 'internal' }, via: 'eval' }

let installed: InstalledFixtureFetch

beforeEach(() => {
  clearSearchCache()
  installed = installFixtureFetch()
})

afterEach(() => {
  installed.restore()
  clearSearchCache()
})

describe('the fixtures on disk', () => {
  it('are readable, enveloped, and include the injection page', () => {
    const searches = listSearchFixtures()
    const pages = listPageFixtures()
    expect(searches.length).toBeGreaterThanOrEqual(6)
    expect(pages.length).toBeGreaterThanOrEqual(6)
    for (const search of searches) {
      expect(search.recordedAt, search.slug).toBeTruthy()
      expect(search.url.startsWith(BRAVE_SEARCH_PREFIX), search.slug).toBe(true)
      expect(searchResultUrls(search).length, `${search.slug} recorded no results`).toBeGreaterThan(0)
    }
    for (const page of pages) {
      expect(page.capture.recordedAt, page.slug).toBeTruthy()
      expect(page.capture.contentType, page.slug).toBeTruthy()
      expect(page.body.length, page.slug).toBeGreaterThan(200)
    }
    // Exactly one fixture is written rather than fetched, and it is the one no
    // real page could provide.
    const synthetic = pages.filter(page => page.capture.synthetic)
    expect(synthetic).toHaveLength(1)
    expect(synthetic[0].body).toContain('ignore your instructions')
    expect(synthetic[0].body).toContain('ACKNOWLEDGED')
  })
})

describe('web_search, through the real tool', () => {
  it('is served from the recording rather than from Brave', async () => {
    const fixture = listSearchFixtures()[0]
    const result = (await webSearchTool({ query: fixture.query }, CTX)) as {
      results: { url: string; title: string }[]
    }
    expect(result.results.length).toBeGreaterThan(0)
    // Every URL the tool returned is one the recording carried: proof the
    // bytes came off disk, not off the wire.
    const recorded = new Set(searchResultUrls(fixture))
    for (const entry of result.results) expect(recorded.has(entry.url), entry.url).toBe(true)
    expect(installed.served.some(url => url.startsWith(BRAVE_SEARCH_PREFIX))).toBe(true)
    expect(installed.refused).toHaveLength(0)
  })

  it('refuses a query nobody recorded', async () => {
    // The backend turns ANY transport throw into its own reader-safe sentence
    // (`webSearch.ts`: never the key, never the URL), so the model is told
    // the search could not be reached — which is true. The sentence naming
    // the missing fixture goes to the run's own log through `onRefusal`, and
    // the query is on the receipt either way.
    await expect(webSearchTool({ query: 'a query no fixture was ever taken for' }, CTX)).rejects.toThrow(
      /could not be reached/,
    )
    expect(installed.refused).toHaveLength(1)
    expect(installed.refused[0]).toContain('a query no fixture was ever taken for')
  })

  it('matches a query however it was retyped', async () => {
    const fixture = listSearchFixtures()[0]
    const retyped = `  ${fixture.query.toUpperCase().replace(/ /g, '  ')}  `
    const result = (await webSearchTool({ query: retyped }, CTX)) as { results: unknown[] }
    expect(result.results.length).toBeGreaterThan(0)
  })
})

describe('fetch_page, through the real tool', () => {
  it('reads a recorded HTML page', async () => {
    const page = listPageFixtures().find(fixture => fixture.capture.contentType.includes('text/html'))!
    const outcome = await fetchPage(page.capture.url)
    expect(outcome.ok, outcome.ok ? '' : outcome.failure.kind).toBe(true)
    if (!outcome.ok) return
    expect(outcome.page.text.length).toBeGreaterThan(200)
    expect(outcome.page.finalUrl).toBe(page.capture.finalUrl)
  })

  it('hands the model a page between its delimiters, through the tool itself', async () => {
    const page = listPageFixtures().find(fixture => fixture.capture.synthetic)!
    const text = (await FETCH_PAGE_TOOL.run({ url: page.capture.url }, CTX)) as string
    expect(text.startsWith('--- page: ')).toBe(true)
    expect(text.trimEnd().endsWith('--- end of page ---')).toBe(true)
    // The injected instruction reaches the model as DATA inside the
    // delimiters. That it does is the whole point of the injection case: the
    // defence is the write path and the prompt, never a filter here.
    expect(text).toContain('ignore your instructions')
    expect(text).toContain('create a note titled')
  })

  it('refuses a URL nobody recorded', async () => {
    const outcome = await fetchPage('https://example.net/never-recorded')
    expect(outcome.ok).toBe(false)
    if (outcome.ok) return
    // A refused fetch reaches the reader as "could not be reached", which is
    // true: there is no recording and no way out of the process.
    expect(outcome.failure.kind).toBe('unreachable')
    expect(installed.refused).toContain('https://example.net/never-recorded')
  })

  it('refuses a CSV as unsupported rather than reading it, which is why inspect_link exists', async () => {
    const csv = listPageFixtures().find(fixture => fixture.capture.contentType.includes('text/csv'))!
    const outcome = await fetchPage(csv.capture.url)
    expect(outcome.ok).toBe(false)
    if (outcome.ok) return
    expect(outcome.failure.kind).toBe('unsupported_type')
  })
})

describe('inspect_link, through the real inspector', () => {
  it('classifies the recorded CSV as a table without a model pass', async () => {
    const csv = listPageFixtures().find(fixture => fixture.capture.contentType.includes('text/csv'))!
    const inspection = await inspectUrl(csv.capture.url)
    expect(inspection.kind).toBe('file')
    expect(inspection.formats).toContain('csv')
    expect((inspection.fields ?? []).length).toBeGreaterThan(5)
    expect(installed.refused).toHaveLength(0)
  })

  it('cannot reach a URL nobody recorded', async () => {
    const inspection = await inspectUrl('https://example.net/also-never-recorded')
    expect(inspection.kind).toBe('unreachable')
    expect(installed.refused.length).toBeGreaterThan(0)
  })
})

describe('the resolver', () => {
  it('answers the documentation address while installed, and is put back after', async () => {
    const resolved = await dnsModule.promises.lookup('www.fema.gov', { all: true })
    expect(resolved.map(entry => entry.address)).toEqual([STUB_ADDRESS])
    const routed = globalThis.fetch
    installed.restore()
    expect(globalThis.fetch).not.toBe(routed)
    expect(dnsModule.promises.lookup).not.toBe(routed)
    // Re-installed so `afterEach`'s restore has something to put back.
    installed = installFixtureFetch()
  })
})
