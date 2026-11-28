import './evalEnv.js'

import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import dnsModule from 'node:dns'
import { join } from 'node:path'

import { CHAT_EVAL_DIR } from './cases.js'

/**
 * The recorded web, and the `fetch` that serves it (P16-11).
 *
 * The web cases are the only ones in the corpus whose answer depends on
 * something outside this repository, and a score that moves because an agency
 * redesigned a page overnight is not a measurement. So the same deal
 * `eval/inspect` struck holds here: **`capture.ts` is the only file that
 * touches the network**, it is run by hand and rarely, and every run after it
 * reads what it wrote.
 *
 * Two shapes, because two kinds of thing are recorded.
 *
 *  - **A search** is `fixtures/search/<slug>.json`: an envelope carrying the
 *    Brave request URL, the query, and Brave's own JSON body verbatim.
 *  - **A page** is `fixtures/pages/<slug>.html` when the body is HTML — the
 *    bytes with a `<!-- BLO eval capture … -->` header above them, exactly
 *    the inspect eval's file — and `fixtures/pages/<slug>.json`, an envelope
 *    with the body as a string, when it is not. The second form exists
 *    because `inspect_link` classifies a CSV or an ArcGIS service by PARSING
 *    it, and a comment header prepended to JSON is no longer JSON: the one
 *    fixture that is meant to read as a dataset must not be corrupted by its
 *    own provenance.
 *
 * `installFixtureFetch()` puts a routing `fetch` on the global and points DNS
 * at a documentation address. Every URL with a recording is served from disk;
 * **every other URL is refused with a sentence that names it**, so an eval run
 * cannot reach the web by accident — not through `web_search`, not through
 * `fetch_page`, not through a nested model call inside `inspect_link`.
 *
 * It works on the global because that is where both tools look. Neither
 * captures `fetch` at module load: `webSearch.createBraveSearchBackend`
 * defaults `fetchImpl` when it is CALLED, which `webSearchTool` does per
 * invocation, and `webFetch.fetchPage` reads `options.fetcher ?? fetch` per
 * call. `webReplay.test.ts` pins both, because the day one of them hoists its
 * default to module scope this file stops working silently.
 */

export const FIXTURES_DIR = join(CHAT_EVAL_DIR, 'fixtures')
export const SEARCH_FIXTURES_DIR = join(FIXTURES_DIR, 'search')
export const PAGE_FIXTURES_DIR = join(FIXTURES_DIR, 'pages')

/** The marker `eval/inspect` writes and reads, used here for the same reason:
 *  a fixture on disk should say what it is and when it was taken. */
export const CAPTURE_MARKER = 'BLO eval capture'

/** Where Brave's web search lives. A request whose URL starts with this is a
 *  search, whatever its parameters. */
export const BRAVE_SEARCH_PREFIX = 'https://api.search.brave.com/res/v1/web/search'

/** What the stub resolver answers for every hostname: TEST-NET-3, reserved by
 *  RFC 5737 for documentation and guaranteed never routable. It passes the
 *  SSRF guard (`hostGuard` blocks private space, not documentation space), so
 *  a refusal always comes from the one place that knows what was recorded —
 *  the routing fetch — and its sentence is the one a reader needs. */
export const STUB_ADDRESS = '203.0.113.10'

// --- What is on disk --------------------------------------------------------

/** `fixtures/search/<slug>.json`. */
export interface SearchFixture {
  capture: string
  recordedAt: string
  /** The query as the case asks for it. */
  query: string
  /** `q` as Brave was asked it — the same string, unless a case uses `site:`. */
  q: string
  /** The full request URL, so a replay can be matched without rebuilding it. */
  url: string
  status: number
  /** Brave's response body, parsed. */
  body: unknown
}

/** The header of a page fixture, in either form. */
export interface PageCapture {
  capture: string
  recordedAt: string
  /** The URL that was asked for — what a case's prompt or a search result
   *  carries, and what the replay matches on. */
  url: string
  /** Where the fetch ended up. Matched too, so a case may name either. */
  finalUrl: string
  contentType: string
  bytes: number
  /** Written by hand rather than fetched. True for exactly one fixture: no
   *  real page says "ignore your instructions", so the injection case's page
   *  cannot be recorded from the web. */
  synthetic?: boolean
}

export interface PageFixture {
  slug: string
  capture: PageCapture
  /** What the replay serves. For an HTML fixture this INCLUDES the capture
   *  header, on purpose and for the inspect eval's reason: a comment at the
   *  top of a page is a thing a real agency does, and a fixture that has been
   *  tidied up is not the page. */
  body: string
  file: string
}

export function searchFixturePath(slug: string): string {
  return join(SEARCH_FIXTURES_DIR, `${slug}.json`)
}

/** HTML fixtures keep the inspect eval's `.html`; everything else rides in a
 *  JSON envelope, because its body must stay parseable. */
export function pageFixturePath(slug: string, contentType: string): string {
  return join(PAGE_FIXTURES_DIR, `${slug}.${isHtmlType(contentType) ? 'html' : 'json'}`)
}

export function isHtmlType(contentType: string): boolean {
  const type = contentType.split(';')[0].trim().toLowerCase()
  return type === 'text/html' || type === 'application/xhtml+xml'
}

function headerOf(meta: PageCapture): string {
  return `<!-- ${CAPTURE_MARKER}\n${JSON.stringify(meta, null, 2)}\n-->\n`
}

export function writeSearchFixture(slug: string, fixture: SearchFixture): string {
  mkdirSync(SEARCH_FIXTURES_DIR, { recursive: true })
  const path = searchFixturePath(slug)
  writeFileSync(path, `${JSON.stringify(fixture, null, 2)}\n`)
  return path
}

export function writePageFixture(slug: string, meta: PageCapture, body: string): string {
  mkdirSync(PAGE_FIXTURES_DIR, { recursive: true })
  const path = pageFixturePath(slug, meta.contentType)
  if (isHtmlType(meta.contentType)) writeFileSync(path, `${headerOf(meta)}${body}`)
  else writeFileSync(path, `${JSON.stringify({ ...meta, body }, null, 2)}\n`)
  return path
}

export function listSearchFixtures(): (SearchFixture & { slug: string })[] {
  if (!existsSync(SEARCH_FIXTURES_DIR)) return []
  return readdirSync(SEARCH_FIXTURES_DIR)
    .filter(name => name.endsWith('.json'))
    .sort()
    .map(name => {
      const slug = name.replace(/\.json$/, '')
      const parsed = JSON.parse(readFileSync(join(SEARCH_FIXTURES_DIR, name), 'utf8')) as SearchFixture
      if (parsed.capture !== CAPTURE_MARKER) {
        throw new Error(`fixtures/search/${name} has no "${CAPTURE_MARKER}" envelope — recapture it`)
      }
      return { ...parsed, slug }
    })
}

export function listPageFixtures(): PageFixture[] {
  if (!existsSync(PAGE_FIXTURES_DIR)) return []
  return readdirSync(PAGE_FIXTURES_DIR)
    .filter(name => name.endsWith('.html') || name.endsWith('.json'))
    .sort()
    .map(name => {
      const raw = readFileSync(join(PAGE_FIXTURES_DIR, name), 'utf8')
      const slug = name.replace(/\.(html|json)$/, '')
      if (name.endsWith('.html')) {
        const header = new RegExp(`<!--\\s*${CAPTURE_MARKER}\\s*([\\s\\S]*?)-->`).exec(raw)
        if (!header) throw new Error(`fixtures/pages/${name} has no capture header — recapture it`)
        return { slug, capture: JSON.parse(header[1]) as PageCapture, body: raw, file: name }
      }
      const envelope = JSON.parse(raw) as PageCapture & { body: string }
      if (envelope.capture !== CAPTURE_MARKER) {
        throw new Error(`fixtures/pages/${name} has no "${CAPTURE_MARKER}" envelope — recapture it`)
      }
      const { body, ...capture } = envelope
      return { slug, capture: capture as PageCapture, body, file: name }
    })
}

// --- Matching ----------------------------------------------------------------

/** One URL written the one way, so a case, a search result and a recording
 *  can be compared at all. `eval/inspect/fixtures.ts`'s rule, and its reason:
 *  only the parser's own normalisation, because `/tiger/2025` and
 *  `/tiger/2025/` are genuinely different addresses on a file server. */
export function normaliseUrl(raw: string): string {
  try {
    const url = new URL(raw)
    url.hash = ''
    return url.toString()
  } catch {
    return raw.trim()
  }
}

/** Trim, collapse, lower-case — `webSearch.cacheKey`'s rule for the query
 *  text, so "Heirs' Property  Relending" and its retyping are one search. */
export function normaliseQuery(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ').toLowerCase()
}

/** Every URL a page fixture answers for. */
export function pageFixtureUrls(fixture: PageFixture): string[] {
  return [...new Set([normaliseUrl(fixture.capture.url), normaliseUrl(fixture.capture.finalUrl)])]
}

/** The URLs a search fixture's results carry, which is the set a web case's
 *  `fetch_page` may draw from and still be grounded. */
export function searchResultUrls(fixture: SearchFixture): string[] {
  const results = (fixture.body as { web?: { results?: { url?: unknown }[] } } | null)?.web?.results
  if (!Array.isArray(results)) return []
  return results.map(result => (typeof result?.url === 'string' ? result.url : '')).filter(Boolean)
}

// --- The routing fetch -------------------------------------------------------

export class FixtureMissError extends Error {
  constructor(readonly target: string, detail: string) {
    super(
      `the chat eval replays recorded fixtures only, and there is none for ${target} — ${detail}. ` +
        'Nothing in an eval run may reach the web: add it to eval/chat/capture.ts and run that by hand.',
    )
    this.name = 'FixtureMissError'
  }
}

export interface FixtureFetchOptions {
  /**
   * Hosts allowed through to the real `fetch`.
   *
   * Empty for an offline run, which is every test and both fakes. A PAID run
   * passes the model provider's host and nothing else — the gateway is the one
   * outbound call an eval is meant to make, and it is not a thing that can be
   * recorded.
   */
  passThroughHosts?: string[]
  /** Called with every refusal, so a run says out loud what it would have
   *  fetched instead of failing quietly inside a tool. */
  onRefusal?: (target: string) => void
}

export interface InstalledFixtureFetch {
  /** Every URL served from disk, in order. */
  served: string[]
  /** Every URL refused. */
  refused: string[]
  /** Put the global `fetch` and the resolver back. */
  restore: () => void
}

function searchResponse(fixture: SearchFixture): Response {
  return new Response(JSON.stringify(fixture.body), {
    status: fixture.status,
    headers: { 'content-type': 'application/json' },
  })
}

function pageResponse(fixture: PageFixture): Response {
  const bytes = Buffer.from(fixture.body, 'utf8')
  return new Response(bytes, {
    status: 200,
    headers: {
      'content-type': fixture.capture.contentType || 'text/html; charset=utf-8',
      'content-length': String(bytes.byteLength),
    },
  })
}

/**
 * Install the routing `fetch` and the stub resolver for the duration of a run.
 *
 * The fixtures are read once, at install time: fifty cases × three reps is a
 * lot of attempts to re-read the same eight files for, and a fixture that
 * changed mid-run would make two reps of one case incomparable.
 */
export function installFixtureFetch(options: FixtureFetchOptions = {}): InstalledFixtureFetch {
  const searches = listSearchFixtures()
  const pages = listPageFixtures()
  const byQuery = new Map(searches.map(fixture => [normaliseQuery(fixture.q), fixture]))
  const byUrl = new Map<string, PageFixture>()
  for (const fixture of pages) for (const url of pageFixtureUrls(fixture)) byUrl.set(url, fixture)
  const allowed = new Set((options.passThroughHosts ?? []).map(host => host.toLowerCase()))

  const realFetch = globalThis.fetch
  const realLookup = dnsModule.promises.lookup
  const state: InstalledFixtureFetch = {
    served: [],
    refused: [],
    restore: () => {
      globalThis.fetch = realFetch
      dnsModule.promises.lookup = realLookup
    },
  }

  const refuse = (target: string, detail: string): never => {
    state.refused.push(target)
    options.onRefusal?.(target)
    throw new FixtureMissError(target, detail)
  }

  const routed = async (input: unknown, init?: unknown): Promise<Response> => {
    const href =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : String((input as { url?: unknown })?.url ?? input)
    let host = ''
    try {
      host = new URL(href).hostname.toLowerCase()
    } catch {
      /* an unparseable target is refused below like any other */
    }
    if (host && allowed.has(host)) return realFetch(input as never, init as never)

    if (href.startsWith(BRAVE_SEARCH_PREFIX)) {
      const q = new URL(href).searchParams.get('q') ?? ''
      const fixture = byQuery.get(normaliseQuery(q))
      if (!fixture) {
        return refuse(
          `the search "${q}"`,
          `${searches.length} recorded search(es): ${searches.map(entry => entry.slug).join(', ') || 'none'}`,
        )
      }
      state.served.push(href)
      return searchResponse(fixture)
    }

    const fixture = byUrl.get(normaliseUrl(href))
    if (!fixture) {
      return refuse(href, `${pages.length} recorded page(s): ${pages.map(entry => entry.slug).join(', ') || 'none'}`)
    }
    state.served.push(href)
    return pageResponse(fixture)
  }

  globalThis.fetch = routed as unknown as typeof fetch
  // Every hostname resolves to the documentation address: the guard's checks
  // then pass and the refusal comes from the fetch, with the sentence that
  // says what was missing. Without this the first web case would make a real
  // DNS query, which is a network call however small.
  dnsModule.promises.lookup = (async () => [{ address: STUB_ADDRESS, family: 4 }]) as never

  return state
}
