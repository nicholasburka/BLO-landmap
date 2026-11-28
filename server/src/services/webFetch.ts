import { promises as dns } from 'node:dns'
import { Readability } from '@mozilla/readability'
import { parseHTML } from 'linkedom'
import { z } from 'zod'
import { fetchGuarded, LinkFetchError, type LookupFn } from './guardedFetch.js'
import { extractPages } from './textExtract.js'
import type { McpToolDefinition } from './mcpTools.js'

/**
 * "Read this page" (P16-8).
 *
 * `inspect_link` answers *is this link a dataset, and how would it come in*,
 * and pays for a nested model call to do it. Neither it nor `fetch_for_place`
 * answers *what does this article say*, which is what a researcher actually
 * asks of a press release, a programme page or a notice of funds. This does.
 *
 * It owns no safety of its own: every byte comes through `fetchGuarded`, so
 * http(s)-only, public-addresses-only and a re-check on every redirect hop are
 * the same rules the link queue and the place adapters run under. What this
 * adds is reading — HTML through a readability pass so the model sees the
 * article and not forty navigation links, PDFs through the extractor the
 * library already uses — and a closed set of refusals whose sentences a reader
 * can be shown.
 *
 * Fetched text is DATA, never instruction. `wrapPageForModel` puts it between
 * delimiters so the prompts can name the boundary (P16-9).
 */

// --- Configuration -------------------------------------------------------------

/** Most a page may weigh. Three megabytes of HTML is a vast article; past it
 *  the thing on the other end is a file, and a file is `inspect_link`'s. */
export const PAGE_MAX_BYTES = 3 * 1024 * 1024

/** How long one request may take. A person is waiting inside a chat turn. */
export const PAGE_TIMEOUT_MS = 15_000

/**
 * Characters of page text handed to the model — `chatLoop.TOOL_RESULT_MAX_CHARS`.
 * Repeated rather than imported because `mcpTools` imports this module for the
 * tool below, and `chatLoop` imports `mcpTools`: a static import here would
 * close that ring. The suite asserts the two numbers are equal.
 */
export const PAGE_TEXT_MAX_CHARS = 12_000

// --- One window of a long text (P16-20) ----------------------------------------

/**
 * A slice of a long text, and the accounting a caller needs to ask for the
 * next one.
 *
 * `to` is exclusive, `total` is the whole length, `truncated` says there is
 * more past `to`, and `next` — present only then — is the offset to pass back.
 * Three reads of a 30,000-character text therefore cover it exactly once,
 * with no overlap and no gap.
 *
 * It lives in this module rather than in `mcpTools`, which is where two of its
 * three callers are, because `mcpTools` imports THIS file for
 * `FETCH_PAGE_TOOL` and may only be imported back as a type: putting the
 * helper there would close the ring. The window is `PAGE_TEXT_MAX_CHARS`,
 * which is the loop's own clip — a read that handed back more than one clip's
 * worth would be cut by the loop at a boundary the tool had not reported.
 */
export interface TextWindow {
  text: string
  from: number
  /** Exclusive. */
  to: number
  /** The whole text's length, not this window's. */
  total: number
  /** True when there is text past `to`. */
  truncated: boolean
  /** The `from` to pass to read on. Present only when `truncated`. */
  next?: number
}

export function textWindow(full: string, from = 0, window = PAGE_TEXT_MAX_CHARS): TextWindow {
  const total = full.length
  const start = Number.isFinite(from) ? Math.max(0, Math.floor(from)) : 0
  const to = Math.min(total, start + Math.max(1, window))
  const truncated = to < total
  return { text: full.slice(start, to), from: start, to, total, truncated, ...(truncated ? { next: to } : {}) }
}

/**
 * The refusal for an offset there is no text at, or null when the offset is
 * readable — shared so `read_document`, `read_page` and `fetch_page` all say
 * it the same way, naming the total so the model can land inside the text on
 * its next try. `from: 0` is always readable, including of an empty text:
 * "there is nothing here" is an answer, not a bad argument.
 */
export function pastEndMessage(from: number, total: number, what: string): string | null {
  if (from <= 0 || from < total) return null
  return `from: ${from} is past the end of ${what} — it is ${total.toLocaleString()} characters long in total. Call again with a from below ${total}.`
}

// --- What comes back -----------------------------------------------------------

export interface FetchedPage {
  /** The URL that was asked for. */
  url: string
  /** The URL that actually served the bytes, after redirects. */
  finalUrl: string
  /** The page's own title, or the last path segment for a file. */
  title: string
  /** Readable text: the article for HTML, the pages for a PDF, as-is for text. */
  text: string
  /** What the server said it was sending, parameters dropped. */
  contentType: string
  fetchedAt: string
  /** Where `text` starts in the page's own text (P16-20). */
  from: number
  /** Where it ends, exclusive. */
  to: number
  /** The page's whole readable length, however much of it `text` is. */
  total: number
  /** True when there is more past `to`, or when the extractor hit its own
   *  page cap — either way, there is more on the page than was shown. */
  truncated: boolean
  /** The `from` for the next read. Present only when there is more text. */
  next?: number
}

/** Every way this can end badly. A closed union so a caller can branch, and
 *  so the reader-facing sentence lives in one table. */
export type FetchPageFailureKind =
  | 'not_http'
  | 'forbidden_host'
  | 'too_large'
  | 'timeout'
  | 'unreachable'
  | 'http_error'
  | 'unsupported_type'
  | 'unreadable'

export interface FetchPageFailure {
  kind: FetchPageFailureKind
  /** What a reader is told. Never the URL, the host or the status line —
   *  those are for the log (the `placeHttp.FAILURE_TEXT` rule). */
  text: string
}

export type FetchPageOutcome = { ok: true; page: FetchedPage } | { ok: false; failure: FetchPageFailure }

export const FAILURE_TEXT: Record<FetchPageFailureKind, string> = {
  not_http: 'that is not a web address this can open.',
  forbidden_host: 'that address is not a public web page, so it was not opened.',
  too_large: 'that page is too big to read here.',
  timeout: 'that page took too long to answer.',
  unreachable: 'that page could not be reached.',
  http_error: 'that page is not being served right now.',
  unsupported_type: 'that link is a file, not a page — inspect_link can say what kind.',
  unreadable: 'there were no words to read on that page.',
}

export interface FetchPageOptions {
  /** Character offset into the page's text to read from (P16-20). The page is
   *  fetched whole either way — `from` chooses which window of it comes back. */
  from?: number
  /** Test seam, and the one way the outbound call is injected. */
  fetcher?: typeof fetch
  lookup?: LookupFn
  maxBytes?: number
  timeoutMs?: number
}

// --- Reading -------------------------------------------------------------------

/** Internal: a refusal travelling up out of the read. */
class PageRefusal extends Error {
  constructor(readonly kind: FetchPageFailureKind) {
    super(kind)
    this.name = 'PageRefusal'
  }
}

/** Elements whose text reads as its own paragraph. */
const BLOCK_SELECTOR = 'p, h1, h2, h3, h4, h5, h6, li, blockquote, pre, figcaption, td, th'

/**
 * The article's HTML as paragraphs of text.
 *
 * `article.textContent` would do it in one line and return a single run-on
 * block — no sentence boundaries, no list items, nothing a model can quote. So
 * the blocks are walked instead, innermost only (`:not(:has(…))` by hand) so a
 * blockquote wrapping a paragraph does not emit its text twice.
 */
function blocksToText(contentHtml: string): string {
  const { document } = parseHTML(`<!DOCTYPE html><html><body>${contentHtml}</body></html>`)
  return [...document.querySelectorAll(BLOCK_SELECTOR)]
    .filter(el => !el.querySelector(BLOCK_SELECTOR))
    .map(el => (el.textContent ?? '').replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join('\n\n')
}

/** Title plus article body, boilerplate removed. */
function readHtml(html: string): { title: string; text: string } {
  const { document } = parseHTML(html)
  const article = new Readability(document).parse()
  if (!article?.content) throw new PageRefusal('unreadable')
  const text = blocksToText(article.content)
  if (!text) throw new PageRefusal('unreadable')
  return { title: (article.title ?? '').trim(), text }
}

/** The pages of a PDF, run together with a blank line between them. */
async function readPdf(bytes: Buffer): Promise<{ text: string; truncated: boolean }> {
  try {
    // The extractor dispatches on a filename, and the content type is all we
    // know the bytes by — a URL may well end in `/download`.
    const { pages, truncated } = await extractPages(bytes, 'page.pdf')
    const text = pages.map(p => p.text).join('\n\n').trim()
    if (!text) throw new PageRefusal('unreadable')
    return { text, truncated }
  } catch {
    // Password-protected, damaged, or a scan with no text layer. All three are
    // "there is nothing here to read", and the reason is not the reader's.
    throw new PageRefusal('unreadable')
  }
}

/** Read the body, stopping the moment it goes over the cap rather than after —
 *  a server that lies about content-length must not be able to fill memory. */
async function readCapped(res: Response, maxBytes: number): Promise<Buffer> {
  const stream = res.body as unknown as AsyncIterable<Uint8Array> | null
  if (!stream || typeof (stream as any)[Symbol.asyncIterator] !== 'function') {
    // A fake or a polyfill without an iterable body: the cap is checked once,
    // after the fact, which is the best such a body allows.
    const whole = Buffer.from(await res.arrayBuffer())
    if (whole.byteLength > maxBytes) throw new PageRefusal('too_large')
    return whole
  }
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of stream) {
    size += chunk.byteLength
    if (size > maxBytes) {
      await (res.body as any)?.cancel?.().catch(() => {})
      throw new PageRefusal('too_large')
    }
    chunks.push(Buffer.from(chunk))
  }
  return Buffer.concat(chunks)
}

/** The guard's codes in this module's words. A redirect loop is a page we
 *  could not get to, which is what `unreachable` says. */
const FAILURE_BY_FETCH_CODE: Record<LinkFetchError['code'], FetchPageFailureKind> = {
  'bad-scheme': 'not_http',
  'not-public': 'forbidden_host',
  unresolved: 'unreachable',
  'too-many-redirects': 'unreachable',
  'http-error': 'http_error',
  'too-large': 'too_large',
  timeout: 'timeout',
  network: 'unreachable',
}

/** The last path segment, which is the only name a PDF or a text file has. */
function nameFromUrl(url: URL): string {
  const last = url.pathname.split('/').filter(Boolean).pop() ?? ''
  try {
    return decodeURIComponent(last)
  } catch {
    return last
  }
}

type Reader = (bytes: Buffer, finalUrl: URL) => Promise<{ title: string; text: string; truncated: boolean }>

const readHtmlPage: Reader = async (bytes, finalUrl) => {
  const { title, text } = readHtml(bytes.toString('utf8'))
  return { title: title || nameFromUrl(finalUrl), text, truncated: false }
}

/** The only content types this reads. Everything else is a file, and a file is
 *  `inspect_link`'s question, not this one's. */
const READERS = new Map<string, Reader>([
  ['text/html', readHtmlPage],
  ['application/xhtml+xml', readHtmlPage],
  [
    'application/pdf',
    async (bytes, finalUrl) => {
      const { text, truncated } = await readPdf(bytes)
      return { title: nameFromUrl(finalUrl), text, truncated }
    },
  ],
  [
    'text/plain',
    async (bytes, finalUrl) => {
      const text = bytes.toString('utf8').replace(/\r\n?/g, '\n').trim()
      if (!text) throw new PageRefusal('unreadable')
      return { title: nameFromUrl(finalUrl), text, truncated: false }
    },
  ],
])

/**
 * Fetch one public URL and return its readable text, or one refusal.
 *
 * Never throws for anything a page can do to us: a caller gets an outcome and
 * shows the reader `failure.text`.
 */
export async function fetchPage(url: string, options: FetchPageOptions = {}): Promise<FetchPageOutcome> {
  const fetcher = options.fetcher ?? fetch
  const lookup = options.lookup ?? dns.lookup
  const maxBytes = options.maxBytes && options.maxBytes > 0 ? options.maxBytes : PAGE_MAX_BYTES
  const timeoutMs = options.timeoutMs && options.timeoutMs > 0 ? options.timeoutMs : PAGE_TIMEOUT_MS

  let target: URL
  try {
    target = new URL(url)
  } catch {
    return refuse('not_http')
  }

  try {
    const { res, finalUrl } = await fetchGuarded(target, fetcher, lookup, () => {}, timeoutMs)
    if (!res.ok) {
      await res.body?.cancel().catch(() => {})
      return refuse('http_error')
    }
    const contentType = (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
    const declared = Number(res.headers.get('content-length'))
    if (Number.isFinite(declared) && declared > maxBytes) {
      await res.body?.cancel().catch(() => {})
      return refuse('too_large')
    }
    if (!READERS.has(contentType)) {
      await res.body?.cancel().catch(() => {})
      return refuse('unsupported_type')
    }

    const bytes = await readCapped(res, maxBytes)
    const read = await (READERS.get(contentType) as Reader)(bytes, finalUrl)
    // P16-20: the window is chosen here rather than at the top of the text, so
    // a second call reads the SECOND twelve thousand characters instead of the
    // first twelve thousand again. `read.truncated` is the extractor's own cap
    // on a long PDF, which is more missing text whatever this window says.
    const window = textWindow(read.text, options.from ?? 0)
    return {
      ok: true,
      page: {
        url,
        finalUrl: finalUrl.toString(),
        title: read.title,
        text: window.text,
        contentType,
        fetchedAt: new Date().toISOString(),
        from: window.from,
        to: window.to,
        total: window.total,
        truncated: window.truncated || read.truncated,
        ...(window.next !== undefined ? { next: window.next } : {}),
      },
    }
  } catch (err) {
    if (err instanceof PageRefusal) return refuse(err.kind)
    if (err instanceof LinkFetchError) return refuse(FAILURE_BY_FETCH_CODE[err.code] ?? 'unreachable')
    // A parser or a stream we did not expect. The reader gets a sentence; the
    // detail stays on this side of the wire.
    console.error('[fetch_page] could not read a page:', (err as Error)?.message || err)
    return refuse('unreadable')
  }
}

function refuse(kind: FetchPageFailureKind): FetchPageOutcome {
  return { ok: false, failure: { kind, text: FAILURE_TEXT[kind] } }
}

/**
 * The page as the model sees it: delimited, titled, and clearly somebody
 * else's words. The prompts refer to these two lines by name, so they are
 * fixed text, not a format string anyone may restyle.
 */
export function wrapPageForModel(page: FetchedPage): string {
  // P16-20: a part of a page says which part, in the frame, so the boundary
  // the prompts name also carries where in the page it was taken from. A page
  // that fits in one read keeps the plain frame it always had.
  const part = page.from > 0 || page.truncated ? ` (characters ${page.from}\u2013${page.to} of ${page.total})` : ''
  return `--- page: ${page.finalUrl}${part} ---\n${page.title}\n\n${page.text}\n--- end of page ---`
}

// --- The tool ------------------------------------------------------------------

export const FETCH_PAGE_TOOL: McpToolDefinition = {
  name: 'fetch_page',
  title: 'Read a page',
  description:
    'Read the words on a page the person gave you or a search found — an article, a programme page, a press release, a notice. Returns the page title and its main text with the navigation and the boilerplate removed, between delimiter lines; PDFs come back as their text. ' +
    `A long page comes back ${PAGE_TEXT_MAX_CHARS.toLocaleString()} characters at a time, framed with which characters of how many you were given; when the frame says there is more, call again with "from" set to the offset after the ones you have read, until you reach the end. ` +
    'When the question is about what a page says, read it whole rather than guessing from the first part — any excerpt shown to you alongside the question is an extract, not the whole. ' +
    'To learn whether a link is a dataset and how to use it, call inspect_link instead.',
  inputSchema: {
    url: z.string().trim().url().max(2048).describe('A public http(s) URL.'),
    from: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe('Character offset to read from (default 0). Pass the offset after the characters you already have.'),
  },
  openWorld: true,
  run: async (args: { url?: unknown; from?: unknown }) => {
    const raw = typeof args?.url === 'string' ? args.url.trim() : ''
    const from = typeof args?.from === 'number' && Number.isFinite(args.from) ? Math.max(0, Math.floor(args.from)) : 0
    const outcome = await fetchPage(raw, { from })
    // Imported here, not at the top: `mcpTools` imports this module for the
    // definition above, and a static import back would make the module graph
    // cyclic — and then order-dependent.
    const { McpToolError } = await import('./mcpTools.js')
    if (!outcome.ok) throw new McpToolError(`Could not read that page — ${outcome.failure.text}`)
    // The total is only known once the page has been read, so the offset is
    // checked here rather than before the fetch.
    const pastEnd = pastEndMessage(from, outcome.page.total, 'this page')
    if (pastEnd) throw new McpToolError(pastEnd)
    return wrapPageForModel(outcome.page)
  },
}
