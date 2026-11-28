import { describe, it, expect, vi, afterEach } from 'vitest'
import {
  fetchPage,
  wrapPageForModel,
  PAGE_TEXT_MAX_CHARS,
  PAGE_MAX_BYTES,
  FETCH_PAGE_TOOL,
  textWindow,
  pastEndMessage,
  type FetchPageFailureKind,
} from './webFetch.js'
import { AGENCY_PAGE, AGENCY_PAGE_TITLE, AGENCY_PAGE_BODY_PHRASES, AGENCY_PAGE_BOILERPLATE, longArticlePage } from '../testutils/fixtures/pages/index.js'
import { makePdf } from '../testutils/fixtures/documents.js'

/**
 * Reading the words on a page (P16-8).
 *
 * Two things are under test and neither is "does fetch work": that the
 * readability pass keeps the article and drops the furniture, and that every
 * way this can fail ends as a closed-union refusal whose sentence a reader
 * could be shown — no host, no status line, no URL.
 */

/** Every host resolves to one public address; literal IPs never reach it. */
const lookup = async () => [{ address: '93.184.216.34', family: 4 }]

/** A fetch that records every URL it was asked for and answers by URL. */
function routingFetch(routes: Record<string, () => Response>): typeof fetch & { urls: string[] } {
  const urls: string[] = []
  const f = async (input: string | URL | Request) => {
    const url = String(input)
    urls.push(url)
    const handler = routes[url]
    if (!handler) throw new Error(`unexpected fetch of ${url}`)
    return handler()
  }
  return Object.assign(f as unknown as typeof fetch, { urls })
}

const serves = (body: BodyInit | null, contentType: string, extra: Record<string, string> = {}, status = 200) => () =>
  new Response(body, { status, headers: { 'content-type': contentType, ...extra } })

/** An endless body of 1 MB chunks, counting how many were asked for. */
function megabyteStream(): { body: ReadableStream<Uint8Array>; chunks: () => number } {
  let chunks = 0
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      chunks += 1
      controller.enqueue(new Uint8Array(1024 * 1024))
    },
  })
  return { body, chunks: () => chunks }
}

const PAGE_URL = 'https://agency.example.gov/programs/relending'

async function page(routes: Record<string, () => Response>, url = PAGE_URL, from?: number) {
  const outcome = await fetchPage(url, { fetcher: routingFetch(routes), lookup, from })
  if (!outcome.ok) throw new Error(`expected a page, got ${outcome.failure.kind}`)
  return outcome.page
}

async function failure(url: string, routes: Record<string, () => Response>, options: Parameters<typeof fetchPage>[1] = {}) {
  const outcome = await fetchPage(url, { fetcher: routingFetch(routes), lookup, ...options })
  if (outcome.ok) throw new Error('expected a refusal')
  return outcome.failure
}

describe('fetchPage — HTML', () => {
  it('keeps the article and drops the navigation, the share row and the footer', async () => {
    const read = await page({ [PAGE_URL]: serves(AGENCY_PAGE, 'text/html; charset=utf-8') })
    expect(read.title).toBe(AGENCY_PAGE_TITLE)
    for (const phrase of AGENCY_PAGE_BODY_PHRASES) expect(read.text).toContain(phrase)
    for (const junk of AGENCY_PAGE_BOILERPLATE) expect(read.text, junk).not.toContain(junk)
    expect(read.contentType).toBe('text/html')
    expect(read.truncated).toBe(false)
    expect(read.url).toBe(PAGE_URL)
    expect(read.finalUrl).toBe(PAGE_URL)
    expect(Date.parse(read.fetchedAt)).toBeGreaterThan(0)
    // Paragraphs survive as paragraphs, not as one run-on line.
    expect(read.text.split('\n\n').length).toBeGreaterThanOrEqual(3)
  })

  it('follows a redirect and reports the url that served the page', async () => {
    const read = await page({
      [PAGE_URL]: () => new Response(null, { status: 301, headers: { location: 'https://agency.example.gov/programs/relending/' } }),
      'https://agency.example.gov/programs/relending/': serves(AGENCY_PAGE, 'text/html'),
    })
    expect(read.url).toBe(PAGE_URL)
    expect(read.finalUrl).toBe('https://agency.example.gov/programs/relending/')
  })

  it('clips a long page and says so', async () => {
    const read = await page({ [PAGE_URL]: serves(longArticlePage(60), 'text/html') })
    expect(read.text.length).toBe(PAGE_TEXT_MAX_CHARS)
    expect(read.truncated).toBe(true)
  })

  it('refuses a page with no words in it', async () => {
    const empty = '<!DOCTYPE html><html><head><title>Gallery</title></head><body><img src="a.png"></body></html>'
    expect((await failure(PAGE_URL, { [PAGE_URL]: serves(empty, 'text/html') })).kind).toBe('unreadable')
  })
})

describe('fetchPage — other readable types', () => {
  it('reads a PDF through the text extractor', async () => {
    const pdf = makePdf(['Relending program notice of funds availability', 'Applications close on 31 March.'])
    const read = await page({ [PAGE_URL]: serves(pdf, 'application/pdf') })
    expect(read.contentType).toBe('application/pdf')
    expect(read.text).toContain('Relending program notice of funds availability')
    expect(read.text).toContain('Applications close on 31 March.')
    expect(read.title).toBe('relending')
  })

  it('passes plain text through as it stands', async () => {
    const read = await page({ [PAGE_URL]: serves('Line one\nLine two\n', 'text/plain; charset=utf-8') })
    expect(read.contentType).toBe('text/plain')
    expect(read.text).toBe('Line one\nLine two')
  })

  it('refuses a type it cannot read', async () => {
    const png = await failure(PAGE_URL, { [PAGE_URL]: serves(Buffer.from([0x89, 0x50, 0x4e, 0x47]), 'image/png') })
    expect(png.kind).toBe('unsupported_type')
    const zip = await failure(PAGE_URL, { [PAGE_URL]: serves('PK', 'application/zip') })
    expect(zip.kind).toBe('unsupported_type')
  })
})

describe('fetchPage — the guard', () => {
  it('refuses a redirect to the metadata service without making the second request', async () => {
    const fetcher = routingFetch({
      [PAGE_URL]: () => new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest/meta-data/' } }),
    })
    const outcome = await fetchPage(PAGE_URL, { fetcher, lookup })
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) expect(outcome.failure.kind).toBe('forbidden_host')
    expect(fetcher.urls).toEqual([PAGE_URL])
  })

  it('refuses a host that resolves anywhere private, and a reserved name, before any request', async () => {
    const fetcher = routingFetch({})
    const privately = await fetchPage('https://intranet.example/x', { fetcher, lookup: async () => [{ address: '10.1.2.3', family: 4 }] })
    expect(privately.ok).toBe(false)
    if (!privately.ok) expect(privately.failure.kind).toBe('forbidden_host')
    expect((await failure('http://localhost:3000/admin', {})).kind).toBe('forbidden_host')
    expect(fetcher.urls).toEqual([])
  })

  it('reports a name the resolver cannot find as unreachable, not as a private host', async () => {
    const fetcher = routingFetch({})
    const unresolvable = async () => { throw Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' }) }
    const outcome = await fetchPage('https://www.farmers.gov/relending', { fetcher, lookup: unresolvable })
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) {
      expect(outcome.failure.kind).toBe('unreachable')
      expect(outcome.failure.text).not.toMatch(/public/)
    }
    expect(fetcher.urls).toEqual([])
  })

  it('refuses anything that is not http(s), and anything that is not a url at all', async () => {
    expect((await failure('ftp://agency.example.gov/pub/data.csv', {})).kind).toBe('not_http')
    expect((await failure('file:///etc/passwd', {})).kind).toBe('not_http')
    expect((await failure('not a url', {})).kind).toBe('not_http')
  })

  it('refuses a declared length over the cap without draining the body', async () => {
    const endless = megabyteStream()
    const big = await failure(PAGE_URL, {
      [PAGE_URL]: serves(endless.body, 'text/html', { 'content-length': String(4 * 1024 * 1024) }),
    })
    expect(big.kind).toBe('too_large')
    // The platform buffers a chunk the moment a Response wraps a stream, so
    // "did not read the body" is read as "did not read toward the cap".
    expect(endless.chunks()).toBeLessThan(3)
  })

  it('stops a body that streams past the cap with no declared length', async () => {
    const endless = megabyteStream()
    const big = await failure(PAGE_URL, { [PAGE_URL]: serves(endless.body, 'text/plain') })
    expect(big.kind).toBe('too_large')
    // It read to the cap and stopped, rather than draining an endless body.
    const megabytes = PAGE_MAX_BYTES / (1024 * 1024)
    expect(endless.chunks()).toBeGreaterThanOrEqual(megabytes)
    expect(endless.chunks()).toBeLessThanOrEqual(megabytes + 3)
  })

  it('gives up on a server that never answers', async () => {
    const hangs = (async (_url: string, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'TimeoutError' })))
      })) as unknown as typeof fetch
    const outcome = await fetchPage(PAGE_URL, { fetcher: hangs, lookup, timeoutMs: 20 })
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) expect(outcome.failure.kind).toBe('timeout')
  })

  it('reports an unreachable server and a redirect loop as unreachable', async () => {
    const dead = (async () => {
      throw Object.assign(new Error('ECONNREFUSED 93.184.216.34:443'), { name: 'TypeError' })
    }) as unknown as typeof fetch
    const outcome = await fetchPage(PAGE_URL, { fetcher: dead, lookup })
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) expect(outcome.failure.kind).toBe('unreachable')

    const routes: Record<string, () => Response> = {}
    for (let i = 0; i <= 8; i++) {
      routes[`https://agency.example.gov/${i}`] = () => new Response(null, { status: 302, headers: { location: `/${i + 1}` } })
    }
    expect((await failure('https://agency.example.gov/0', routes)).kind).toBe('unreachable')
  })

  it('reports a status the server refused on', async () => {
    const gone = await failure(PAGE_URL, { [PAGE_URL]: serves('<h1>Not found</h1>', 'text/html', {}, 404) })
    expect(gone.kind).toBe('http_error')
    expect((await failure(PAGE_URL, { [PAGE_URL]: serves('', 'text/html', {}, 503) })).kind).toBe('http_error')
  })
})

describe('failure text', () => {
  it('never names the host, the url or the status line', async () => {
    const host = 'agency.example.gov'
    const collected: { kind: FetchPageFailureKind; text: string }[] = [
      await failure(`https://${host}/x`, { [`https://${host}/x`]: serves('', 'text/html', {}, 404) }),
      await failure(`https://${host}/x`, { [`https://${host}/x`]: serves('PK', 'application/zip') }),
      await failure(`https://${host}/x`, { [`https://${host}/x`]: serves('<img>', 'text/html') }),
      await failure(`ftp://${host}/x`, {}),
      await failure('http://localhost/x', {}),
      await failure(`https://${host}/x`, { [`https://${host}/x`]: serves('x', 'text/html', { 'content-length': String(9 * 1024 * 1024) }) }),
    ]
    const kinds = new Set(collected.map(f => f.kind))
    expect(kinds.size).toBe(collected.length)
    for (const { kind, text } of collected) {
      expect(text, kind).not.toContain(host)
      expect(text, kind).not.toContain('localhost')
      expect(text, kind).not.toContain('http')
      expect(text, kind).not.toMatch(/\b(404|503|9437184)\b/)
      // A sentence, not a code.
      expect(text.length, kind).toBeGreaterThan(15)
    }
  })
})

describe('wrapPageForModel', () => {
  it('frames the text between delimiters the prompts can name', async () => {
    const read = await page({ [PAGE_URL]: serves('Line one\nLine two\n', 'text/plain') })
    const wrapped = wrapPageForModel(read)
    const lines = wrapped.split('\n')
    expect(lines[0]).toBe(`--- page: ${PAGE_URL} ---`)
    expect(lines[1]).toBe('relending')
    expect(lines[2]).toBe('')
    expect(lines[3]).toBe('Line one')
    expect(lines[4]).toBe('Line two')
    expect(lines[5]).toBe('--- end of page ---')
    expect(wrapped.endsWith('--- end of page ---')).toBe(true)
  })
})

describe('FETCH_PAGE_TOOL', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('is a read that reaches outside, and its description points dataset questions at inspect_link', () => {
    expect(FETCH_PAGE_TOOL.name).toBe('fetch_page')
    expect(FETCH_PAGE_TOOL.openWorld).toBe(true)
    expect(FETCH_PAGE_TOOL.write).toBeUndefined()
    expect(FETCH_PAGE_TOOL.description).toMatch(/inspect_link/)
    expect(FETCH_PAGE_TOOL.description).toMatch(/read the words on a page/i)
  })

  it('rejects anything that is not a url before a request is made', () => {
    const schema = FETCH_PAGE_TOOL.inputSchema.url as { safeParse: (v: unknown) => { success: boolean } }
    expect(schema.safeParse('https://agency.example.gov/x').success).toBe(true)
    expect(schema.safeParse('agency.example.gov').success).toBe(false)
    expect(schema.safeParse(42).success).toBe(false)
  })

  it('hands back the wrapped page, and a refusal as a tool error', async () => {
    // A literal public address: the default resolver is never reached, so the
    // handler runs exactly as it does in production, offline.
    const url = 'https://93.184.216.34/programs/relending'
    vi.stubGlobal('fetch', routingFetch({ [url]: serves(AGENCY_PAGE, 'text/html') }))
    const text = (await FETCH_PAGE_TOOL.run({ url }, {} as never)) as string
    expect(text.startsWith(`--- page: ${url} ---`)).toBe(true)
    expect(text).toContain(AGENCY_PAGE_BODY_PHRASES[0])

    const { McpToolError } = await import('./mcpTools.js')
    vi.stubGlobal('fetch', routingFetch({ [url]: serves('PK', 'application/zip') }))
    const err = await FETCH_PAGE_TOOL.run({ url }, {} as never).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(McpToolError)
    expect((err as Error).message).not.toContain('93.184.216.34')
  })
})

describe('the clip is the loop’s clip', () => {
  it('reads to the same ceiling a tool result does', async () => {
    const { TOOL_RESULT_MAX_CHARS } = await import('./chatLoop.js')
    expect(PAGE_TEXT_MAX_CHARS).toBe(TOOL_RESULT_MAX_CHARS)
  })

  /**
   * The frame is a CONTRACT, and the loop is the other party to it: the
   * citation sweep reads the url back off the opening line
   * (`chatLoop.parseFetchedPage`) rather than keeping a second copy of the
   * page. P16-20 put the window into that line, so the loop's `PAGE_OPEN` has
   * to allow it — `/^--- page: (\S+)( \(characters [\d\u2013 ]+of [\d,]+\))? ---$/`
   * or any equivalent that keeps group 1 the url alone.
   *
   * Asserted from this side because this side changed the line: a long page
   * whose url the loop can no longer read is a page the answer cannot cite,
   * and nothing else in the suite would say so.
   */
  it('is still a frame the loop can read the url back off, window and all', async () => {
    const { parseFetchedPage } = await import('./chatLoop.js')
    const read = await page({ [PAGE_URL]: serves('abcdefghij'.repeat(3_000), 'text/plain') })
    expect(read.truncated).toBe(true)
    const parsed = parseFetchedPage(wrapPageForModel(read))
    expect(parsed?.url).toBe(PAGE_URL)
    expect(parsed?.title).toBe('relending')
  })
})

// --- Paging a long read (P16-20) -------------------------------------------------

describe('textWindow', () => {
  it('pages a 30,000-character text in three calls with no overlap and no gap', () => {
    const full = 'abcdefghij'.repeat(3_000)
    expect(full).toHaveLength(30_000)

    const first = textWindow(full)
    expect(first).toMatchObject({ from: 0, to: 12_000, total: 30_000, truncated: true, next: 12_000 })
    const second = textWindow(full, first.next!)
    expect(second).toMatchObject({ from: 12_000, to: 24_000, total: 30_000, truncated: true, next: 24_000 })
    const third = textWindow(full, second.next!)
    expect(third).toMatchObject({ from: 24_000, to: 30_000, total: 30_000, truncated: false })
    // `next` is the offset to continue from, and only exists when there is more.
    expect(third.next).toBeUndefined()

    expect(first.text + second.text + third.text).toBe(full)
    expect(first.text).toHaveLength(12_000)
    expect(third.text).toHaveLength(6_000)
  })

  it('reads a short text whole, from 0 to its end', () => {
    expect(textWindow('four')).toEqual({ text: 'four', from: 0, to: 4, total: 4, truncated: false })
    expect(textWindow('')).toEqual({ text: '', from: 0, to: 0, total: 0, truncated: false })
  })

  it('takes a window size, and treats a negative or fractional offset as 0', () => {
    expect(textWindow('abcdef', 2, 2)).toMatchObject({ text: 'cd', from: 2, to: 4, truncated: true, next: 4 })
    expect(textWindow('abcdef', -5).from).toBe(0)
    expect(textWindow('abcdef', 2.7).from).toBe(2)
  })
})

describe('pastEndMessage', () => {
  it('names the total when the offset is past the end, and says nothing when it is not', () => {
    expect(pastEndMessage(0, 0, 'this page')).toBeNull()
    expect(pastEndMessage(11_999, 12_000, 'this page')).toBeNull()
    const message = pastEndMessage(61_400, 61_400, '"big.pdf"')!
    expect(message).toContain('61,400')
    expect(message).toContain('"big.pdf"')
    expect(message).toMatch(/past the end/i)
    expect(pastEndMessage(99_999, 61_400, 'this page')).toContain('61,400')
  })
})

describe('fetchPage — from (P16-20)', () => {
  const body = 'abcdefghij'.repeat(3_000)
  const routes = { [PAGE_URL]: serves(body, 'text/plain') }

  it('reports the whole length and hands back one window of it', async () => {
    const first = await page(routes)
    expect(first.total).toBe(30_000)
    expect(first.from).toBe(0)
    expect(first.to).toBe(PAGE_TEXT_MAX_CHARS)
    expect(first.truncated).toBe(true)
    expect(first.next).toBe(PAGE_TEXT_MAX_CHARS)
    expect(first.text).toHaveLength(PAGE_TEXT_MAX_CHARS)
  })

  it('continues from the offset the last read handed back', async () => {
    const second = await page(routes, PAGE_URL, 12_000)
    expect(second).toMatchObject({ from: 12_000, to: 24_000, total: 30_000, truncated: true, next: 24_000 })
    const third = await page(routes, PAGE_URL, 24_000)
    expect(third).toMatchObject({ from: 24_000, to: 30_000, truncated: false })
    expect(third.next).toBeUndefined()
    const first = await page(routes)
    expect(first.text + second.text + third.text).toBe(body)
  })

  it('still reports the extractor’s own truncation as truncation', async () => {
    const read = await page({ [PAGE_URL]: serves(longArticlePage(60), 'text/html') })
    expect(read.truncated).toBe(true)
    expect(read.total).toBeGreaterThan(PAGE_TEXT_MAX_CHARS)
  })
})

describe('wrapPageForModel — the frame says which part this is', () => {
  const body = 'abcdefghij'.repeat(3_000)
  const routes = { [PAGE_URL]: serves(body, 'text/plain') }

  it('names the characters and the total when there is more than one window', async () => {
    const first = wrapPageForModel(await page(routes))
    expect(first.split('\n')[0]).toBe(`--- page: ${PAGE_URL} (characters 0\u201312000 of 30000) ---`)
  })

  it('leaves the frame plain when the whole page fits in one read', async () => {
    const whole = wrapPageForModel(await page({ [PAGE_URL]: serves('Line one\n', 'text/plain') }))
    expect(whole.split('\n')[0]).toBe(`--- page: ${PAGE_URL} ---`)
  })
})

describe('FETCH_PAGE_TOOL — from', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('takes a from of 0 or more and refuses anything else', () => {
    const schema = FETCH_PAGE_TOOL.inputSchema.from as { safeParse: (v: unknown) => { success: boolean } }
    expect(schema.safeParse(0).success).toBe(true)
    expect(schema.safeParse(12_000).success).toBe(true)
    expect(schema.safeParse(-1).success).toBe(false)
    expect(schema.safeParse(1.5).success).toBe(false)
  })

  it('says to read the page whole, and that an excerpt is an extract', () => {
    expect(FETCH_PAGE_TOOL.description).toMatch(/from/)
    expect(FETCH_PAGE_TOOL.description).toMatch(/extract/i)
  })

  it('refuses an offset past the end, naming the total', async () => {
    const url = 'https://93.184.216.34/programs/relending'
    vi.stubGlobal('fetch', routingFetch({ [url]: serves('short', 'text/plain') }))
    const { McpToolError } = await import('./mcpTools.js')
    const err = await FETCH_PAGE_TOOL.run({ url, from: 500 }, {} as never).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(McpToolError)
    expect((err as Error).message).toContain('5')
    expect((err as Error).message).toMatch(/past the end/i)
  })
})
