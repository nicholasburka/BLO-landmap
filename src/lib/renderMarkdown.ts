/**
 * Render untrusted markdown as sanitized HTML. Two profiles:
 *
 * - renderMarkdown: LLM output. Restricted subset (bold, italic, lists,
 *   links, line breaks); every anchor is forced to a hardened new tab.
 * - renderWikiMarkdown: internal wiki pages (P5-15). Adds headings, tables,
 *   and code blocks, and leaves INTERNAL links (same-origin paths like
 *   /wiki/... or /library/...) untouched so the SPA router can intercept
 *   them; external links stay hardened new-tab.
 *
 * Both parse with `marked` in GFM mode and sanitize with DOMPurify. Output
 * goes into v-html so sanitization is not optional.
 *
 * Both also render an INTERNAL link as a *reference* (P16-26): the title,
 * a leading kind mark, and the path on hover. See `referenceAttributes`.
 */

import { marked, Marked } from 'marked'
import DOMPurify from 'dompurify'

marked.setOptions({
  gfm: true,
  breaks: true,
})

/**
 * Embed blocks (P5-17): a fenced code block naming a saved view or catalog
 * entry becomes an inert placeholder div that hydrateEmbeds() (wikiEmbeds.ts)
 * later replaces with a live card. Two authoring styles work:
 *
 *     ```view:tn-target-counties        ```
 *     ```                               view:tn-target-counties
 *                                       ```
 *
 * The slug must match the wiki/view slug shape — anything else stays an
 * ordinary code block. Inline code (`view:x`) is never an embed, so prose
 * ABOUT embeds renders literally. Only the wiki profile uses this renderer;
 * LLM output can never fabricate a placeholder (div isn't in LLM_TAGS).
 *
 * P7-4 adds a third keyword, `map:<view-slug>` — the same view, mounted as a
 * live canvas instead of summarised as a card. It is a third KEYWORD and not a
 * new tag or attribute on purpose: the placeholder shape is identical, so the
 * sanitizer's allowlist (`WIKI_TAGS` / `WIKI_ATTR`) does not move, and the
 * worst a forged `map:` div can do is what a forged `view:` div can — render
 * something whose slug hydration re-validates before it fetches anything.
 */
const EMBED_BLOCK = /^(view|entry|map):([a-z0-9][a-z0-9-]{0,79})$/

const wikiMarked = new Marked({ gfm: true, breaks: true })
wikiMarked.use({
  renderer: {
    code({ text, lang }) {
      const target = (lang ?? '').trim() || text.trim()
      const match = EMBED_BLOCK.exec(target)
      if (!match) return false // fall through to default code rendering
      // match[2] is regex-constrained to [a-z0-9-], safe to interpolate.
      return `<div data-embed="${match[1]}" data-embed-slug="${match[2]}">${match[1]}:${match[2]}</div>\n`
    },
  },
})

// Which profile the (synchronous) sanitize call below is running under.
// DOMPurify hooks are global, so the hook reads this flag instead of us
// registering/removing hooks per call.
let activeProfile: 'llm' | 'wiki' = 'llm'

/** Internal = a same-origin path: starts with exactly one '/'. Anything
 *  else — absolute URLs, protocol-relative '//host', missing href — is
 *  external and gets the hardened new-tab treatment. Browsers also read a
 *  leading '/\\' as protocol-relative ('/\\evil.example' → https://evil.example),
 *  so the path is resolved against a fixed origin and any backslash counts
 *  as external (P5-19 audit). Exported for the wiki click interceptor, which
 *  must agree with the sanitiser on what "internal" means. */
export function isInternalHref(href: string | null): boolean {
  if (!href || !href.startsWith('/') || href.startsWith('//') || href.includes('\\')) return false
  try {
    return new URL(href, 'https://internal.invalid').origin === 'https://internal.invalid'
  } catch {
    return false
  }
}

/**
 * P16-26 — one way to refer to a thing, for the reader.
 *
 * A link into the app is a *reference*: the thing's title, a small leading
 * mark saying what kind of thing it is, and its path on hover. The mark is a
 * CSS `::before` on `.ref-<kind>` (`src/assets/base.css`), so the treatment is
 * defined once and reached by a class — which is what lets an answer, a
 * citation, a table cell and a wiki page all render a reference the same way
 * without a component that `v-html` could not mount anyway.
 *
 * The kind is read off the PATH, because that is all a markdown link carries.
 * `/library/<slug>` is a dataset, a document, a note or a source and the path
 * cannot say which, so it is the generic `entry` — except with `?row=`, which
 * is a row inside one. A caller that knows better (a citation carries its own
 * `kind`) passes it to `referenceAttributes`.
 */
export type ReferenceKind =
  | 'page'
  | 'dataset'
  | 'document'
  | 'note'
  | 'source'
  | 'row'
  | 'view'
  | 'layer'
  | 'place'
  | 'set'
  | 'entry'
  | 'link'

/** The word for each kind, used in the hover title. */
export const REFERENCE_LABEL: Record<ReferenceKind, string> = {
  page: 'page',
  dataset: 'dataset',
  document: 'document',
  note: 'note',
  source: 'data source',
  row: 'row',
  view: 'saved view',
  layer: 'map layer',
  place: 'place report',
  set: 'working set',
  entry: 'library entry',
  link: 'in this app',
}

/** What a catalog or citation `kind` is called here. Anything else is a
 *  library entry, which is what an unknown kind of catalog row is. */
const KIND_NAMES: Record<string, ReferenceKind> = {
  wiki: 'page',
  page: 'page',
  dataset: 'dataset',
  document: 'document',
  note: 'note',
  source: 'source',
  row: 'row',
  view: 'view',
  layer: 'layer',
  place: 'place',
  'working-set': 'set',
}

/** `[prefix, kind]`, first match wins. A prefix needs something after it: a
 *  link to `/wiki` is the index of pages, not a page. */
const PATH_KINDS: [RegExp, ReferenceKind][] = [
  [/^\/wiki\/[^/?#]/, 'page'],
  [/^\/library\/[^/?#]+(?:\/data)?\?(?:[^#]*&)?row=/, 'row'],
  [/^\/library\/[^/?#]/, 'entry'],
  [/^\/views\/[^/?#]/, 'view'],
  [/^\/\?view=[^&#]/, 'view'],
  [/^\/layers\/[^/?#]/, 'layer'],
  [/^\/\?layers=[^&#]/, 'layer'],
  [/^\/sets\/[^/?#]/, 'set'],
  [/^\/place(?:[/?#]|$)/, 'place'],
]

/** The kind of thing an in-app path points at. */
export function referenceKind(href: string | null): ReferenceKind {
  if (!isInternalHref(href)) return 'link'
  return PATH_KINDS.find(([pattern]) => pattern.test(href as string))?.[1] ?? 'link'
}

/**
 * The class and hover title for one reference — bound with `v-bind` where the
 * link is a `RouterLink` rather than rendered markdown.
 *
 * `kind` is what the caller knows about the thing (a citation's `kind`), and
 * the path decides when it knows nothing: `/library/<slug>` could be three
 * kinds, and a citation saying `document` is better than the generic mark.
 */
export function referenceAttributes(href: string, kind?: string): { class: string; title: string } {
  const named = kind ? KIND_NAMES[kind] : undefined
  const resolved = named ?? referenceKind(href)
  const label = REFERENCE_LABEL[resolved]
  return {
    class: `ref ref-${resolved}`,
    title: resolved === 'link' ? href : `${label} · ${href}`,
  }
}

// Harden links: force anchors to open in a new tab with the opener
// relationship severed, so a link can't navigate this tab or tabnab it.
// The wiki profile exempts internal paths, which the SPA router handles.
// Registered once at module level.
//
// P16-26: an internal link is also marked as a reference, in both profiles —
// one treatment, whether it was written into an answer or onto a page. The
// class and title are set HERE rather than allowed through the sanitiser, so
// a model or a page cannot forge either: `class` is not in `ALLOWED_ATTR`, and
// a `title` the markdown carried is replaced by the path.
DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName === 'A') {
    const href = node.getAttribute('href')
    if (isInternalHref(href)) {
      const reference = referenceAttributes(href as string)
      node.setAttribute('class', reference.class)
      node.setAttribute('title', reference.title)
      if (activeProfile === 'wiki') {
        node.removeAttribute('target')
        node.removeAttribute('rel')
        return
      }
      // The LLM profile keeps the new tab: a chat answer's link opens the
      // thing beside the conversation instead of navigating away from a turn
      // that may still be streaming. Only the external hardening is being
      // reused — `rel` on a same-origin path costs nothing.
    }
    node.setAttribute('target', '_blank')
    node.setAttribute('rel', 'noopener noreferrer')
  }
})

const LLM_TAGS = [
  'p', 'br', 'strong', 'em', 'b', 'i', 'u', 'code',
  'ul', 'ol', 'li', 'blockquote', 'a', 'span', 'hr',
  // P14-4: an answer comparing four counties across three columns IS a table,
  // and without these the pipes and dashes arrived as running prose. Tables
  // only — an answer is still not a page, so no headings, no `pre`, no `div`,
  // no `img`.
  'table', 'thead', 'tbody', 'tr', 'th', 'td',
]

const WIKI_TAGS = [
  ...LLM_TAGS,
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'pre',
  'div', // embed placeholders (P5-17)
]

const ALLOWED_ATTR = ['href', 'title', 'target', 'rel']

// Wiki-only: the two embed data attributes, listed explicitly (ALLOW_DATA_ATTR
// stays false so arbitrary data-* is still stripped). A hand-written
// <div data-embed=…> in page markdown survives sanitization on purpose —
// hydration validates the slug and builds cards via createElement/textContent,
// so the worst a forged placeholder can do is render a card.
const WIKI_ATTR = [...ALLOWED_ATTR, 'data-embed', 'data-embed-slug']

export function renderMarkdown(source: string): string {
  const raw = marked.parse(source, { async: false }) as string
  activeProfile = 'llm'
  return DOMPurify.sanitize(raw, {
    ALLOWED_TAGS: LLM_TAGS,
    ALLOWED_ATTR,
    ALLOW_DATA_ATTR: false,
  })
}

export function renderWikiMarkdown(source: string): string {
  const raw = wikiMarked.parse(source, { async: false }) as string
  activeProfile = 'wiki'
  try {
    return DOMPurify.sanitize(raw, {
      ALLOWED_TAGS: WIKI_TAGS,
      ALLOWED_ATTR: WIKI_ATTR,
      ALLOW_DATA_ATTR: false,
    })
  } finally {
    activeProfile = 'llm'
  }
}
