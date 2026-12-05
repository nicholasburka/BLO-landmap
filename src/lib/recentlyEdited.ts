/**
 * Edit rows from the audit log — one row per entry, edit actions only
 * (P6-5; folded into the landing's single "Recently changed" list by
 * `recentActivity` as of 2026-12-05).
 *
 * The catalog cannot say who changed something: `updatedAt` is the newest
 * object in the bucket with no name on it. The audit log has the name, so
 * these rows come from `GET /api/library/recent-edits`.
 */
import { internalFetch } from './apiBase'

export interface EditTarget {
  slug: string
  title: string
  kind: string
  href: string
}

export interface EditRow {
  /** ISO time of the last edit to this entry. */
  at: string
  /** Who made it, by username. */
  actor: string
  target: EditTarget
}

/** A row as the landing renders it. */
export interface RecentEdit extends EditRow {
  /** Whether to mark it "yours". */
  mine: boolean
}

/** Asked for more rows than the list shows, because the first few may all be
 *  one person's and the "by anyone" half still has to find something. */
const FETCH_LIMIT = 24

function asTarget(value: unknown): EditTarget | null {
  if (!value || typeof value !== 'object') return null
  const t = value as Partial<EditTarget>
  if (typeof t.slug !== 'string' || !t.slug || typeof t.href !== 'string' || !t.href) return null
  return { slug: t.slug, title: typeof t.title === 'string' && t.title ? t.title : t.slug, kind: String(t.kind ?? ''), href: t.href }
}

/** Like the activity feed, a failed call throws: the block is its own panel
 *  and says so, rather than pretending the library has never been touched. */
export async function fetchRecentEdits(limit: number = FETCH_LIMIT): Promise<EditRow[]> {
  const res = await internalFetch(`/api/library/recent-edits?limit=${encodeURIComponent(String(limit))}`)
  if (!res.ok) throw new Error(`recent edits request failed (${res.status})`)
  const body = await res.json()
  const rows = Array.isArray(body?.rows) ? (body.rows as unknown[]) : []
  return rows
    .map(row => {
      const r = (row ?? {}) as Partial<EditRow>
      const target = asTarget(r.target)
      return target ? { at: String(r.at ?? ''), actor: String(r.actor ?? ''), target } : null
    })
    .filter((row): row is EditRow => row !== null)
}
