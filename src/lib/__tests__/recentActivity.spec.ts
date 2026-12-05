import { describe, it, expect } from 'vitest'
import { recentActivity, MINE_COUNT, RECENT_TOTAL } from '../recentActivity'
import type { CatalogEntry } from '../libraryCatalog'
import type { EditRow } from '../recentlyEdited'

const entry = (slug: string, updatedAt: string | undefined, kind = 'dataset', status = 'published'): CatalogEntry =>
  ({
    slug,
    kind,
    title: slug.replace(/-/g, ' '),
    category: 'economic',
    status,
    tags: [],
    meta: {},
    files: [],
    bytes: 0,
    ...(updatedAt ? { updatedAt } : {}),
  }) as CatalogEntry

const edit = (slug: string, actor: string, at: string, kind = 'wiki'): EditRow => ({
  at,
  actor,
  target: { slug, title: slug.replace(/-/g, ' '), kind, href: kind === 'wiki' ? `/wiki/${slug}` : `/library/${slug}` },
})

describe('recentActivity — one list for the landing', () => {
  it('merges catalog changes and edits per entry, newest first', () => {
    const rows = recentActivity(
      [entry('qcew-manufacturing-county', '2026-12-05T08:00:00Z'), entry('organizations', '2026-11-01T00:00:00Z')],
      [edit('funding', 'nick', '2026-12-04T12:00:00Z')],
      null,
    )
    expect(rows.map(r => [r.slug, r.actor])).toEqual([
      ['qcew-manufacturing-county', null],
      ['funding', 'nick'],
      ['organizations', null],
    ])
    expect(rows[0].href).toBe('/library/qcew-manufacturing-county')
    expect(rows[1].href).toBe('/wiki/funding')
  })

  it('names the person only when their edit is the latest change', () => {
    const rows = recentActivity(
      // Annotated in March, re-pushed in December: the push is the news.
      [entry('coal-mines', '2026-12-01T00:00:00Z'), entry('landholders', '2026-09-01T00:00:00Z')],
      [edit('coal-mines', 'maria', '2026-03-01T00:00:00Z', 'dataset'), edit('landholders', 'omar', '2026-09-20T00:00:00Z', 'dataset')],
      null,
    )
    expect(rows.map(r => [r.slug, r.actor, r.at])).toEqual([
      ['coal-mines', null, '2026-12-01T00:00:00.000Z'],
      ['landholders', 'omar', '2026-09-20T00:00:00.000Z'],
    ])
  })

  it('treats an upload and its audit row a moment later as one event, credited to the person', () => {
    const rows = recentActivity(
      [entry('field-notes', '2026-12-05T09:00:00Z', 'document')],
      [edit('field-notes', 'nick', '2026-12-05T08:59:30Z', 'document')],
      null,
    )
    expect(rows).toHaveLength(1)
    expect(rows[0].actor).toBe('nick')
    expect(rows[0].at).toBe('2026-12-05T09:00:00.000Z')
    expect(rows[0].kind).toBe('document')
  })

  it('hoists the person’s own latest changes, marked, then fills from everything else', () => {
    const edits = [
      edit('a', 'maria', '2026-12-05T10:00:00Z'),
      edit('b', 'nick', '2026-12-05T09:00:00Z'),
      edit('c', 'maria', '2026-12-05T08:00:00Z'),
      edit('d', 'maria', '2026-12-05T07:00:00Z'),
      edit('e', 'maria', '2026-12-05T06:00:00Z'),
    ]
    const rows = recentActivity([entry('pushed', '2026-12-05T09:30:00Z')], edits, 'maria')
    expect(rows.map(r => [r.slug, r.mine])).toEqual([
      ['a', true],
      ['c', true],
      ['d', true],
      ['pushed', false],
      ['b', false],
      ['e', false],
    ])
    expect(rows.filter(r => r.mine)).toHaveLength(MINE_COUNT)
  })

  it('caps the list, skips archived entries and rows without a time', () => {
    const entries = Array.from({ length: 12 }, (_, i) => entry(`e${i}`, `2026-12-0${(i % 9) + 1}T00:00:00Z`))
    entries.push(entry('archived', '2026-12-09T00:00:00Z', 'dataset', 'archived'))
    entries.push(entry('undated', undefined))
    const rows = recentActivity(entries, [edit('late', 'x', 'not a date')], null)
    expect(rows).toHaveLength(RECENT_TOTAL)
    expect(rows.map(r => r.slug)).not.toContain('archived')
    expect(rows.map(r => r.slug)).not.toContain('undated')
    expect(rows.map(r => r.slug)).not.toContain('late')
  })

  it('keeps the catalog title and category when an edit row only knows the slug', () => {
    const rows = recentActivity(
      [{ ...entry('organizations', '2026-12-05T08:00:00Z'), title: 'Organizations (BLO)' }],
      [edit('organizations', 'nick', '2026-12-05T08:00:10Z', '')],
      null,
    )
    expect(rows[0].title).toBe('Organizations (BLO)')
    expect(rows[0].category).toBe('economic')
    expect(rows[0].kind).toBe('dataset')
  })
})
