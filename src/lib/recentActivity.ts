/**
 * One "Recent" list for the library landing (2026-12-05).
 *
 * The page used to show two: "Recently edited" (audit rows — a person filed,
 * uploaded or edited something) and "Most recent items" (catalog rows by the
 * newest bucket object, which is how a CLI push or a reindex shows up). To a
 * reader they are the same question — what changed lately? — so this merges
 * them per entry: the newer of the two times wins, and the row names the
 * person only when the person's edit IS the latest change. A dataset someone
 * annotated in March and the CLI re-pushed today reads as "today", not as
 * that person's work.
 */
import type { CatalogEntry } from './libraryCatalog'
import { entryHref } from './kb'
import type { EditRow } from './recentlyEdited'

export interface RecentRow {
  slug: string
  kind: string
  title: string
  href: string
  category: string
  /** ISO time of the latest change, whichever source saw it. */
  at: string
  /** The username when the latest change was that person's edit; null when
   *  the latest change came from a push or a reindex. */
  actor: string | null
  /** Whether to mark it "yours". */
  mine: boolean
}

/** How many of the person's own changes lead the list, and how long it gets. */
export const MINE_COUNT = 3
export const RECENT_TOTAL = 8

/** An upload writes the file and then audits it, so the audit row trails the
 *  bucket time by a moment. Inside this window the two are one event. */
const SAME_EVENT_MS = 60_000

function parse(iso: string | undefined): number {
  const t = iso ? Date.parse(iso) : NaN
  return Number.isFinite(t) ? t : 0
}

/**
 * Merge catalog rows and edit rows into one list, newest first, with the
 * person's own latest changes hoisted and marked.
 */
export function recentActivity(
  entries: CatalogEntry[],
  edits: EditRow[],
  username: string | null | undefined,
  { mine = MINE_COUNT, total = RECENT_TOTAL }: { mine?: number; total?: number } = {},
): RecentRow[] {
  const bySlug = new Map<string, RecentRow & { t: number }>()

  for (const entry of entries) {
    if (entry.status === 'archived') continue
    const t = parse(entry.updatedAt)
    if (!t) continue
    bySlug.set(entry.slug, {
      slug: entry.slug,
      kind: entry.kind,
      title: entry.title,
      href: entryHref(entry),
      category: entry.category,
      at: new Date(t).toISOString(),
      actor: null,
      mine: false,
      t,
    })
  }

  for (const edit of edits) {
    const t = parse(edit.at)
    if (!t) continue
    const existing = bySlug.get(edit.target.slug)
    if (existing && existing.t > t + SAME_EVENT_MS) continue // the files moved on since this edit
    bySlug.set(edit.target.slug, {
      slug: edit.target.slug,
      kind: edit.target.kind || existing?.kind || '',
      title: existing?.title || edit.target.title,
      href: edit.target.href,
      category: existing?.category ?? '',
      at: new Date(Math.max(t, existing?.t ?? 0)).toISOString(),
      actor: edit.actor,
      mine: false,
      t: Math.max(t, existing?.t ?? 0),
    })
  }

  const rows = [...bySlug.values()].sort((a, b) => b.t - a.t)
  const me = (username ?? '').trim()
  const own = me ? rows.filter(r => r.actor === me).slice(0, mine) : []
  const taken = new Set(own.map(r => r.slug))
  const rest = rows.filter(r => !taken.has(r.slug)).slice(0, Math.max(0, total - own.length))
  return [...own.map(r => ({ ...r, mine: true })), ...rest].map(({ t: _t, ...row }) => row)
}
