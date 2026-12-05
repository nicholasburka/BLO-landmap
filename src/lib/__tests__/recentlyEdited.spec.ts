import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { fetchRecentEdits } from '../recentlyEdited'

describe('fetchRecentEdits', () => {
  const fetchMock = vi.fn()

  beforeEach(() => {
    fetchMock.mockReset()
    vi.stubGlobal('fetch', fetchMock)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  const ok = (body: unknown) =>
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => body } as unknown as Response)

  it('asks the route for more rows than the list shows', async () => {
    ok({ rows: [] })
    await fetchRecentEdits()
    expect(fetchMock.mock.calls[0][0]).toContain('/api/library/recent-edits?limit=24')
  })

  it('keeps the rows that can be opened and drops the ones that cannot', async () => {
    ok({
      rows: [
        { at: 'now', actor: 'maria', target: { slug: 'home', title: 'Start here', kind: 'wiki', href: '/wiki/home' } },
        // No target at all, and a target with no href: neither is a link.
        { at: 'now', actor: 'maria' },
        { at: 'now', actor: 'maria', target: { slug: 'x', title: 'X', kind: 'note' } },
      ],
    })
    const rows = await fetchRecentEdits()
    expect(rows.map(r => r.target.slug)).toEqual(['home'])
  })

  it('falls back to the slug when a row has lost its title', async () => {
    ok({ rows: [{ at: 'now', actor: 'nick', target: { slug: 'land-loss', href: '/library/land-loss' } }] })
    const rows = await fetchRecentEdits()
    expect(rows[0].target.title).toBe('land-loss')
    expect(rows[0].target.kind).toBe('')
  })

  it('throws when the request fails, so the block can say so', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 503, json: async () => ({}) } as unknown as Response)
    await expect(fetchRecentEdits()).rejects.toThrow('recent edits request failed (503)')
  })

  it('treats a body with no rows as no edits', async () => {
    ok({})
    await expect(fetchRecentEdits()).resolves.toEqual([])
  })
})
