/**
 * One way to refer to a thing (P16-26).
 *
 * A library thing is referred to as a markdown link whose text is its title
 * and whose href is its in-app path:
 *
 *     [Land Loss Prevention Project](/library/organizations?row=llpp)
 *     [Water sources brief](/wiki/water-sources-brief)
 *
 * That form — *the reference* — is what the model is SHOWN in every tool
 * result, what prompt rule 8 asks it to write, what the server restores when
 * it forgets, and what `renderMarkdown` renders for the reader. Nothing new
 * is parsed: it is an ordinary markdown link.
 *
 * This module is the one definition of the form, and it is deliberately
 * pure — no env, no imports, no database. `chatLoop.ts` renders tool results
 * and runs the restore pass with it; `mcpTools.ts` puts a `ref` on every
 * result that carries a title and an href. Were it to read
 * `publicSiteUrl()` from `mcpTools.ts` itself, the two files would import
 * each other, so the site prefix is a PARAMETER (`siteUrl`) wherever an
 * absolute href has to be turned back into a path.
 */

/** A title long enough to be its own reference. A one- or two-character
 *  title ("US", "GA") matches too much prose to be linked safely. */
export const REFERENCE_TITLE_MIN = 3

/** Titles are a line; a reference whose text ran to a paragraph would be
 *  unreadable in prose and unmatchable in an answer. */
const REFERENCE_TITLE_MAX = 200

/** One field of a rendered list line, clipped so a single long description
 *  cannot crowd out the rest of the list inside the result's own cap. */
const FIELD_MAX = 400

/** How deep `rememberIn` walks a tool result looking for things, and how many
 *  nodes it will look at. A 12,000-character result is bounded; a cyclic or
 *  pathological one must be too. */
const WALK_DEPTH = 6
const WALK_NODES = 2_000

/** A thing this turn touched: what it is called, and where it lives. */
export interface ReferenceTarget {
  title: string
  /** An in-app path, always starting with a single '/'. */
  href: string
}

/** A title as markdown link text: the brackets that would end it early are
 *  escaped, and newlines are not part of a title. */
function linkText(title: string): string {
  return title.replace(/\s+/g, ' ').trim().replace(/([[\]])/g, '\\$1')
}

/**
 * The reference for one thing, or `''` when it cannot have one.
 *
 * `path` must be an in-app path — a reference points INTO the app, and an
 * off-site address is a plain link, not a reference.
 */
export function refTo(title: unknown, path: unknown): string {
  const text = typeof title === 'string' ? linkText(title) : ''
  const href = appPathOf(path)
  if (!text || !href) return ''
  return `[${text.slice(0, REFERENCE_TITLE_MAX)}](${href})`
}

/**
 * The in-app path an href names, or `''` when it names somewhere else.
 *
 * Tool results carry `appUrl(path)`, which is the bare path unless
 * `PUBLIC_SITE_URL` is set — so a caller that knows the site prefix passes
 * it and an absolute link to our own app still resolves to its path. Anything
 * else (another origin, a protocol-relative `//host`, a backslash a browser
 * would read as one) is external and gets no reference. The same rule
 * `src/lib/renderMarkdown.ts`'s `isInternalHref` applies on the client.
 */
export function appPathOf(href: unknown, siteUrl = ''): string {
  const raw = typeof href === 'string' ? href.trim() : ''
  if (!raw) return ''
  const site = siteUrl.replace(/\/+$/, '')
  const path = site && raw.startsWith(`${site}/`) ? raw.slice(site.length) : raw
  if (!path.startsWith('/') || path.startsWith('//') || path.includes('\\')) return ''
  return path
}

/**
 * The things one turn touched, by title.
 *
 * Filled from the excerpts the turn retrieved, from every tool result it was
 * handed, and from what it proposed — and read by the restore pass, which
 * links a title only if it is in here. Nothing is guessed: a title this turn
 * never saw is left alone, whatever it looks like.
 *
 * First href wins. A thing named twice in a turn is one thing, and the
 * earliest sighting is the one the model was reading when it wrote the name.
 */
export class TurnReferences {
  private byTitle = new Map<string, string>()

  get size(): number {
    return this.byTitle.size
  }

  /** One thing, if it can be referred to at all. */
  remember(title: unknown, href: unknown, siteUrl = ''): void {
    const text = typeof title === 'string' ? title.replace(/\s+/g, ' ').trim() : ''
    const path = appPathOf(href, siteUrl)
    if (text.length < REFERENCE_TITLE_MIN || !path) return
    if (!this.byTitle.has(text)) this.byTitle.set(text, path)
  }

  /**
   * Every `{title|name, href}` pair anywhere inside a tool result.
   *
   * Walked rather than taught the shape of each tool: `search_library` keeps
   * its hits under `results`, `list_views` under `views`, a place report
   * under `sources` and `queries`, and a row hit is one more of the same.
   * One walk covers all of them and the next one nobody has written yet.
   */
  rememberIn(data: unknown, siteUrl = ''): void {
    let budget = WALK_NODES
    const seen = new Set<object>()
    const walk = (node: unknown, depth: number): void => {
      if (budget <= 0 || depth > WALK_DEPTH || !node || typeof node !== 'object') return
      if (seen.has(node as object)) return
      seen.add(node as object)
      budget--
      if (Array.isArray(node)) {
        for (const item of node) walk(item, depth + 1)
        return
      }
      const record = node as Record<string, unknown>
      this.remember(record.title ?? record.name, record.href, siteUrl)
      for (const value of Object.values(record)) walk(value, depth + 1)
    }
    walk(data, 0)
  }

  /** Longest title first, so "Water sources brief, 2024" is linked as itself
   *  rather than as "Water sources brief" followed by a stray ", 2024". */
  targets(): ReferenceTarget[] {
    return [...this.byTitle.entries()]
      .map(([title, href]) => ({ title, href }))
      .sort((a, b) => b.title.length - a.title.length || a.title.localeCompare(b.title))
  }
}

// --- Rendering a list for the model --------------------------------------------

/** The keys a line shows on its own, and therefore never repeats in the tail. */
const SHOWN_KEYS = new Set(['title', 'name', 'href', 'ref', 'kind'])
/** The first of these that an item carries is its one-line snippet. */
const SNIPPET_KEYS = ['snippet', 'description', 'summary']

function scalarText(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') return value.replace(/\s+/g, ' ').trim()
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return ''
}

function fieldText(value: unknown): string {
  const flat = Array.isArray(value)
    ? value.map(scalarText).filter(Boolean).join(', ')
    : scalarText(value)
  return flat.length > FIELD_MAX ? `${flat.slice(0, FIELD_MAX)}…` : flat
}

/**
 * Whether a value would LOSE something written as `key: value`.
 *
 * The rendering keeps every field, so anything it cannot write out honestly
 * sends the whole result back to JSON rather than quietly dropping a key: a
 * list of objects (`place_report` carries two), or an object nested deeper
 * than the one level the tail flattens. Scalars, lists of scalars and a flat
 * object are all representable.
 */
function lossy(value: unknown, depth = 0): boolean {
  if (!value || typeof value !== 'object') return false
  if (Array.isArray(value)) return value.some(item => !!item && typeof item === 'object')
  if (depth > 0) return true
  return Object.values(value as Record<string, unknown>).some(inner => lossy(inner, depth + 1))
}

/**
 * `key: value` pairs for everything the line itself did not say, nested
 * objects flattened one level (`dates.covers`) so nothing is lost — or `null`
 * when a field cannot be written out at all, which sends the whole result
 * back to JSON.
 */
function tailOf(item: Record<string, unknown>, snippetKey: string): string | null {
  const pairs: string[] = []
  for (const [key, value] of Object.entries(item)) {
    if (SHOWN_KEYS.has(key) || key === snippetKey) continue
    if (lossy(value)) return null
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      for (const [sub, inner] of Object.entries(value as Record<string, unknown>)) {
        const text = fieldText(inner)
        if (text) pairs.push(`${key}.${sub}: ${text}`)
      }
      continue
    }
    const text = fieldText(value)
    if (text) pairs.push(`${key}: ${text}`)
  }
  return pairs.join(' · ')
}

function isListItem(value: unknown, siteUrl: string): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const item = value as Record<string, unknown>
  const title = typeof item.title === 'string' ? item.title : typeof item.name === 'string' ? item.name : ''
  return !!title.trim() && !!appPathOf(item.href, siteUrl)
}

/**
 * A list-shaped tool result as the model reads it (P16-26), or `null` when the
 * result is not a list of things.
 *
 * One hit of `search_library` renders at about 1,200 characters of
 * pretty-printed JSON, so a full page of ten is already past the loop's
 * 12,000-character clip — and what the model takes from it is a title and a
 * link it then has to assemble itself. Here each item is one line that BEGINS
 * with its reference, so the thing the model should copy is the thing it is
 * shown:
 *
 *     query: heirs property · count: 2
 *
 *     1. [Heirs' Property Research](/library/heirs-property) — dataset · Who owns land without clear title.
 *        slug: heirs-property · organization: USDA · coverage: Georgia · dates.covers: 2019-2023
 *
 * Every other field is kept, as `key: value` on the tail line: a result that
 * dropped `whatItAnswers` or the three dates would make the tool's own
 * description a lie. Empty values are omitted — `''` means nobody wrote one,
 * which is what their absence says too — and a result carrying a field this
 * format cannot write out (a SECOND list of things, an object nested two
 * deep) goes back as JSON whole, rather than as a tidy list with a key
 * missing.
 *
 * An item's own `ref` field is used verbatim when it has one (`mcpTools.ts`),
 * so the form the model copies is the form the result declares; a result from
 * before that field exists has one built from its title and href.
 */
export function renderListForModel(data: unknown, siteUrl = ''): string | null {
  const envelope = Array.isArray(data) ? {} : ((data ?? {}) as Record<string, unknown>)
  let items: Record<string, unknown>[] | null = null
  let listKey = ''

  if (Array.isArray(data)) {
    if (data.length && data.every(item => isListItem(item, siteUrl))) items = data as Record<string, unknown>[]
  } else if (data && typeof data === 'object') {
    for (const [key, value] of Object.entries(envelope)) {
      if (!Array.isArray(value) || value.length === 0) continue
      if (!value.every(item => isListItem(item, siteUrl))) continue
      items = value as Record<string, unknown>[]
      listKey = key
      break
    }
  }
  if (!items) return null

  const header: string[] = []
  for (const [key, value] of Object.entries(envelope)) {
    if (key === listKey) continue
    if (lossy(value)) return null
    const text = fieldText(value)
    if (text) header.push(`${key}: ${text}`)
  }

  const lines: string[] = []
  for (const [i, item] of items.entries()) {
    const title = typeof item.title === 'string' ? item.title : (item.name as string)
    const ref = typeof item.ref === 'string' && item.ref.trim() ? item.ref.trim() : refTo(title, appPathOf(item.href, siteUrl))
    const snippetKey = SNIPPET_KEYS.find(key => fieldText(item[key])) ?? ''
    const parts = [fieldText(item.kind), snippetKey ? fieldText(item[snippetKey]) : ''].filter(Boolean)
    const first = `${i + 1}. ${ref}${parts.length ? ` — ${parts.join(' · ')}` : ''}`
    const tail = tailOf(item, snippetKey)
    if (tail === null) return null
    lines.push(tail ? `${first}\n   ${tail}` : first)
  }

  return [...(header.length ? [header.join(' · '), ''] : []), ...lines].join('\n')
}

// --- Restoring a reference the model dropped -----------------------------------

/**
 * Where a title must NOT be linked, in the order a reader would say them:
 * inside a fenced block, inside an inline code span, inside a link that
 * already exists (text or href), in a heading, or inside a bare URL.
 *
 * Computed on the answer as the model wrote it. A title found anywhere else
 * is prose, and prose is what this pass is for.
 */
const PROTECTED: RegExp[] = [
  /```[\s\S]*?(?:```|$)/g,
  /`[^`\n]*`/g,
  /!?\[[^\]\n]*\]\([^)\s]*(?:\s+"[^"]*")?\)/g,
  /^[ \t]{0,3}#{1,6}[^\n]*$/gm,
  /\bhttps?:\/\/\S+/g,
]

function protectedRanges(text: string): [number, number][] {
  const ranges: [number, number][] = []
  for (const pattern of PROTECTED) {
    for (const match of text.matchAll(pattern)) {
      if (match.index === undefined) continue
      ranges.push([match.index, match.index + match[0].length])
    }
  }
  return ranges
}

/** A word character on either side means this is part of a longer word, not
 *  the name of a thing: "Water" inside "Watershed" is not a reference. */
function isWholeMatch(text: string, start: number, end: number): boolean {
  const before = text[start - 1] ?? ''
  const after = text[end] ?? ''
  return !/[A-Za-z0-9]/.test(before) && !/[A-Za-z0-9]/.test(after)
}

export interface RestoredAnswer {
  /** What the reader sees. */
  text: string
  /** How many references the server had to add. 0 means the model wrote them
   *  all itself, which is the point of showing it the form. */
  added: number
}

/**
 * Link the titles the model named but did not link (P16-26).
 *
 * Models drop rule 8's link and write a bare title, most often in the short
 * message after moving content onto a page; the reader is then handed a name
 * to go and find. This pass gives the name back its href — and nothing more
 * than that:
 *
 *  - **Only a thing this turn touched.** The targets come from the turn's
 *    excerpts, tool results and proposals. A title nobody saw is never
 *    linked, so the pass cannot invent a page.
 *  - **Exact and case-sensitive**, on whole words. "Homesteading Fact Manual"
 *    matches itself and not "homesteading fact manuals".
 *  - **Longest titles first**, so the fullest name wins where two overlap.
 *  - **Once per title.** A name said three times is linked the first time; an
 *    answer is not a concordance.
 *  - **Never inside** a link that already exists, a code span, a fenced block,
 *    a heading or a bare URL — which is what makes it idempotent: run it on
 *    its own output and nothing changes, because every reference it added is
 *    now a link.
 */
export function restoreReferences(answer: string, targets: ReferenceTarget[]): RestoredAnswer {
  if (!answer || targets.length === 0) return { text: answer, added: 0 }
  // Longest first, here rather than only in `TurnReferences.targets()`: the
  // rule is a property of the pass, not of how its caller happened to sort.
  const longestFirst = [...targets].sort((a, b) => b.title.length - a.title.length || a.title.localeCompare(b.title))
  const ranges = protectedRanges(answer)
  const inRange = (start: number, end: number): boolean =>
    ranges.some(([from, to]) => start < to && end > from)

  const edits: { start: number; end: number; text: string }[] = []
  for (const target of longestFirst) {
    if (target.title.length < REFERENCE_TITLE_MIN) continue
    const ref = refTo(target.title, target.href)
    if (!ref) continue
    let from = 0
    for (;;) {
      const at = answer.indexOf(target.title, from)
      if (at === -1) break
      const end = at + target.title.length
      if (!inRange(at, end) && isWholeMatch(answer, at, end)) {
        edits.push({ start: at, end, text: ref })
        // Linked now, so no shorter title may be matched inside it.
        ranges.push([at, end])
        break
      }
      from = at + 1
    }
  }
  if (edits.length === 0) return { text: answer, added: 0 }

  let text = answer
  for (const edit of edits.sort((a, b) => b.start - a.start)) {
    text = `${text.slice(0, edit.start)}${edit.text}${text.slice(edit.end)}`
  }
  return { text, added: edits.length }
}
