import { describe, it, expect } from 'vitest'
import { mount, RouterLinkStub } from '@vue/test-utils'
import ChatResultTable from '../ChatResultTable.vue'

/**
 * P14-5 — the rows behind a tool line.
 *
 * `query_dataset` returning 412 rows rendered as "Queried the organizations
 * table · 412 rows": the model read the sample and the reader got a number.
 * Collapsed by default on purpose — a transcript is a conversation, and a
 * table is a detour the reader should choose rather than be handed.
 */
const mountIt = (result: Record<string, unknown>) =>
  mount(ChatResultTable, {
    props: { result },
    global: { stubs: { RouterLink: RouterLinkStub } },
  })

const RESULT = {
  columns: ['Name', 'HQ State'],
  rows: [
    { Name: 'Land Loss Prevention Project', 'HQ State': 'NC' },
    { Name: 'Federation of Southern Cooperatives', 'HQ State': 'GA' },
  ],
  total: 412,
  href: '/library/organizations/data',
}

describe('ChatResultTable (P14-5)', () => {
  it('stays shut until it is asked for', () => {
    const w = mountIt(RESULT)
    expect(w.find('[data-testid="chat-result-rows"]').exists()).toBe(false)
    expect(w.get('[data-testid="chat-result-toggle"]').text()).toBe('Show 2 rows')
  })

  it('renders the rows, in the columns the server sent', async () => {
    const w = mountIt(RESULT)
    await w.get('[data-testid="chat-result-toggle"]').trigger('click')
    expect(w.findAll('th').map(h => h.text())).toEqual(['Name', 'HQ State'])
    expect(w.findAll('tbody tr')).toHaveLength(2)
    expect(w.get('tbody tr').text()).toContain('Land Loss Prevention Project')
  })

  it('says how much of the match it is showing', () => {
    expect(mountIt(RESULT).get('[data-testid="chat-result-count"]').text()).toBe('showing 2 of 412')
  })

  it('says nothing about the count when it is showing all of them', () => {
    expect(mountIt({ ...RESULT, total: 2 }).find('[data-testid="chat-result-count"]').exists()).toBe(false)
  })

  it('offers the table explorer, where sorting and filtering live', () => {
    expect(mountIt(RESULT).getComponent(RouterLinkStub).props('to')).toBe('/library/organizations/data')
  })

  it('renders an empty cell as a dash rather than a gap', async () => {
    const w = mountIt({ columns: ['a', 'b'], rows: [{ a: '', b: null }], total: 1 })
    await w.get('[data-testid="chat-result-toggle"]').trigger('click')
    expect(w.findAll('td').map(c => c.text())).toEqual(['—', '—'])
  })

  it('renders nothing at all with no rows', () => {
    expect(mountIt({ columns: ['a'], rows: [], total: 0 }).find('[data-testid="chat-result"]').exists()).toBe(false)
  })
})

/**
 * P16-9 — the rows under a web search.
 *
 * `web_search` carries its leads the way a query carries its rows, and a lead
 * is only useful if the reader can open it. A cell whose whole value is an
 * http(s) address becomes a link out; nothing else changes, because every
 * other table here holds data and not addresses.
 */
describe('ChatResultTable — a url in a cell (P16-9)', () => {
  const SEARCH = {
    columns: ['title', 'url', 'snippet'],
    rows: [
      { title: 'Heirs Property Relending Program', url: 'https://www.farmers.gov/heirs', snippet: 'Loans to resolve ownership.' },
    ],
    total: 2,
  }

  it('renders an http(s) cell as a link that opens away from the transcript', async () => {
    const w = mountIt(SEARCH)
    await w.get('[data-testid="chat-result-toggle"]').trigger('click')
    const link = w.get('[data-testid="chat-result-rows"] a')
    expect(link.attributes('href')).toBe('https://www.farmers.gov/heirs')
    expect(link.attributes('target')).toBe('_blank')
    expect(link.attributes('rel')).toContain('noopener')
    expect(link.text()).toBe('https://www.farmers.gov/heirs')
  })

  it('leaves every other cell as text', async () => {
    const w = mountIt(SEARCH)
    await w.get('[data-testid="chat-result-toggle"]').trigger('click')
    expect(w.findAll('[data-testid="chat-result-rows"] a')).toHaveLength(1)
    // Not a url, however it reads: a value is a link only if it IS an address.
    const text = mountIt({ columns: ['a'], rows: [{ a: 'see https://x.example for more' }], total: 1 })
    await text.get('[data-testid="chat-result-toggle"]').trigger('click')
    expect(text.findAll('[data-testid="chat-result-rows"] a')).toHaveLength(0)
    // An in-app path is never an EXTERNAL link; P16-26 makes it a reference,
    // which is the suite below.
    const path = mountIt({ columns: ['a'], rows: [{ a: '/library/organizations' }], total: 1 })
    await path.get('[data-testid="chat-result-toggle"]').trigger('click')
    expect(path.get('[data-testid="chat-result-rows"] a').attributes('target')).toBeUndefined()
  })

  it('shows no "Open the table" when the server sent no href', () => {
    expect(mountIt(SEARCH).find('[data-testid="chat-result-open"]').exists()).toBe(false)
  })
})

/**
 * P16-26 — a cell that IS an in-app path is a reference.
 *
 * The same treatment the answer above the table gives a link: the mark for
 * what kind of thing it is, and the path on hover. A row hit's href column
 * points at the row itself, and a path printed as text is one the reader has
 * to copy by hand.
 */
describe('ChatResultTable — a reference in a cell (P16-26)', () => {
  const ROWS = {
    columns: ['Organization', 'href'],
    rows: [{ Organization: 'Land Loss Prevention Project', href: '/library/organizations?row=llpp' }],
    total: 1,
  }

  it('routes the cell in the app, marked for its kind, with the path on hover', async () => {
    const w = mountIt(ROWS)
    await w.get('[data-testid="chat-result-toggle"]').trigger('click')
    const link = w.findComponent(RouterLinkStub)
    expect(link.props('to')).toBe('/library/organizations?row=llpp')
    expect(link.attributes('class')).toContain('ref-row')
    expect(link.attributes('title')).toBe('row · /library/organizations?row=llpp')
    // In the app, so never a new tab.
    expect(link.attributes('target')).toBeUndefined()
  })

  it('leaves a cell that merely mentions a path as text', async () => {
    const w = mountIt({ columns: ['a'], rows: [{ a: 'filed under /library/organizations' }], total: 1 })
    await w.get('[data-testid="chat-result-toggle"]').trigger('click')
    expect(w.findAll('[data-testid="chat-result-rows"] a')).toHaveLength(0)
  })

  it('refuses a path a browser would read as off-site', async () => {
    const w = mountIt({ columns: ['a'], rows: [{ a: '//evil.example' }, { a: '/\\evil.example' }], total: 2 })
    await w.get('[data-testid="chat-result-toggle"]').trigger('click')
    expect(w.findAll('[data-testid="chat-result-rows"] a')).toHaveLength(0)
  })
})
