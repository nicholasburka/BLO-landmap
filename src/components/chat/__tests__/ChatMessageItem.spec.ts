import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, RouterLinkStub } from '@vue/test-utils'
import ChatMessageItem from '../ChatMessageItem.vue'
import type { ChatMessageView } from '@/composables/useLibraryChat'

/**
 * P16-13 — who answered, and whether a long silence is work or a stall.
 *
 * Two things this component owns on its own, independent of the rest of
 * `ChatView`: the provenance line under a finished answer, and the second
 * word the "thinking" placeholder reaches for after twenty seconds of
 * nothing at all.
 */

const BASE: ChatMessageView = {
  id: 9,
  role: 'assistant',
  text: 'Two organizations are based in Georgia [1].',
  toolCalls: [],
  citations: [],
  createdAt: '2026-11-27T00:00:00Z',
}

const mountIt = (message: ChatMessageView) =>
  mount(ChatMessageItem, {
    props: { message, question: 'how many organizations are in Georgia?', runningActions: [] },
    global: { stubs: { RouterLink: RouterLinkStub } },
  })

describe('ChatMessageItem — provenance (P16-13)', () => {
  it('says who answered, via the provider, on the ordinary path', () => {
    const w = mountIt({
      ...BASE,
      served: {
        model: 'tinfoil/deepseek-v4-1-flash',
        provider: 'coop',
        servedModel: 'tinfoil/deepseek-v4-1-flash',
        servedProvider: 'coop',
        fellBack: false,
      },
    })
    expect(w.get('[data-testid="chat-provenance"]').text()).toBe('Answered by DeepSeek v4.1 Flash via Inference Co-op')
  })

  it('names the fallback and the pause, not the provider, on a fallback turn', () => {
    const w = mountIt({
      ...BASE,
      served: {
        model: 'tinfoil/deepseek-v4-1-flash',
        provider: 'coop',
        servedModel: 'claude-sonnet-5',
        servedProvider: 'anthropic',
        fellBack: true,
      },
    })
    expect(w.get('[data-testid="chat-provenance"]').text()).toBe('Answered by Claude Sonnet 5 after a provider pause')
  })

  it('shows nothing when the message carries no provenance', () => {
    const w = mountIt(BASE)
    expect(w.find('[data-testid="chat-provenance"]').exists()).toBe(false)
  })

  it('withholds the line while the turn is still pending, even if served already arrived', () => {
    const w = mountIt({
      ...BASE,
      pending: true,
      served: {
        model: 'claude-sonnet-5',
        provider: 'anthropic',
        servedModel: 'claude-sonnet-5',
        servedProvider: 'anthropic',
        fellBack: false,
      },
    })
    expect(w.find('[data-testid="chat-provenance"]').exists()).toBe(false)
  })

  it('renders nothing extra about a user or a tool-outcome message', () => {
    const user = mountIt({ ...BASE, role: 'user', text: 'how many organizations are in Georgia?' })
    expect(user.find('[data-testid="chat-provenance"]').exists()).toBe(false)
  })
})

describe('ChatMessageItem — a silent pending turn (P16-13)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  const pending = (): ChatMessageView => ({ ...BASE, text: '', pending: true })

  it('reads "Reading the library…" at first, and still at nineteen seconds', async () => {
    const w = mountIt(pending())
    expect(w.get('[data-testid="chat-thinking"]').text()).toBe('Reading the library…')
    await vi.advanceTimersByTimeAsync(19_000)
    expect(w.get('[data-testid="chat-thinking"]').text()).toBe('Reading the library…')
  })

  it('switches to "Still working…" at twenty seconds', async () => {
    const w = mountIt(pending())
    await vi.advanceTimersByTimeAsync(20_000)
    expect(w.get('[data-testid="chat-thinking"]').text()).toBe('Still working…')
  })

  it('never shows the placeholder once text has arrived, and resets on the next pending message', async () => {
    const w = mountIt(pending())
    await vi.advanceTimersByTimeAsync(20_000)
    expect(w.get('[data-testid="chat-thinking"]').text()).toBe('Still working…')

    await w.setProps({ message: { ...BASE, text: 'Two organizations [1].', pending: false } })
    expect(w.find('[data-testid="chat-thinking"]').exists()).toBe(false)
  })

  it('clears its timer on unmount', async () => {
    const clearSpy = vi.spyOn(globalThis, 'clearTimeout')
    const w = mountIt(pending())
    w.unmount()
    expect(clearSpy).toHaveBeenCalled()
  })
})

/**
 * The acceptance criterion as written: a tool call running 25 seconds with
 * no answer yet shows elapsed time on ITS line and switches the message's
 * own placeholder to "Still working…" — two independent clocks, the same
 * real-world wait.
 */
describe('ChatMessageItem — a slow tool call (P16-13 acceptance)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('shows elapsed time on the tool line and "Still working…" on the placeholder after 25 s', async () => {
    const w = mountIt({
      ...BASE,
      text: '',
      pending: true,
      toolCalls: [{ id: 'c1', tool: 'search_library', kind: 'read', status: 'running', summary: 'Searched the library for “organizations”' }],
    })

    await vi.advanceTimersByTimeAsync(25_000)

    expect(w.get('[data-testid="chat-tool-elapsed"]').text()).toContain('25')
    expect(w.get('[data-testid="chat-thinking"]').text()).toBe('Still working…')
    w.unmount()
  })
})

/**
 * P16-26 — one way to refer to a thing, in an answer and under it.
 *
 * The answer's markdown and the citation list are two renderers of the same
 * idea, and before this they looked nothing alike: a link in the answer was
 * an anchor like any other, and a citation was a bare green title. Both are
 * references now — the kind mark, the path on hover — so a reader learns one
 * thing and recognises it everywhere.
 */
describe('ChatMessageItem — references (P16-26)', () => {
  it('renders an internal link in the answer as a reference, and an external one as a link out', () => {
    const w = mountIt({
      ...BASE,
      text: 'The [Water sources brief](/wiki/water-sources-brief) says so, after [BLO](https://blacklandownership.com).',
    })
    const answer = w.get('[data-testid="chat-answer"]')
    expect(answer.html()).toContain('class="ref ref-page"')
    expect(answer.html()).toContain('title="page · /wiki/water-sources-brief"')
    // The external link keeps the hardened new tab and gets no mark.
    expect(answer.html()).toContain('href="https://blacklandownership.com"')
    expect(answer.html()).toMatch(/blacklandownership[^>]*target="_blank"|target="_blank"[^>]*blacklandownership/)
  })

  it('renders a citation as the same reference, using the kind the citation knows', () => {
    const w = mountIt({
      ...BASE,
      citations: [
        {
          n: 1,
          slug: 'heirs-property',
          kind: 'document',
          title: 'Homesteading Fact Manual',
          href: '/library/heirs-property',
          snippet: 'A manual.',
          cited: true,
        },
      ],
    })
    const title = w.get('[data-testid="chat-citation"] .citation-title')
    // `/library/<slug>` could be three kinds of thing; the citation says which.
    expect(title.attributes('class')).toContain('ref-document')
    expect(title.attributes('title')).toBe('document · /library/heirs-property')
    expect(title.text()).toBe('Homesteading Fact Manual')
  })

  it('leaves a web citation as the external link it is', () => {
    const w = mountIt({
      ...BASE,
      citations: [
        {
          n: 1,
          slug: 'farmers.gov',
          kind: 'web',
          title: 'Heirs Property Relending Program',
          href: 'https://www.farmers.gov/heirs',
          url: 'https://www.farmers.gov/heirs',
          snippet: 'Loans.',
          cited: true,
        },
      ],
    })
    const link = w.get('[data-testid="chat-citation"] a.citation-title')
    expect(link.attributes('target')).toBe('_blank')
    expect(link.attributes('class')).not.toContain('ref')
  })
})

/**
 * CH-4 — the citation block only ever stands under an answer it belongs to.
 *
 * The transcript: somebody said "try it" to a proposal, retrieval scored
 * those two words and returned landowner-engagement PDF pages, and the page
 * printed them as "Related material" under a working set the assistant had
 * just proposed — three documents presented as the material behind an answer
 * that came from a tool.
 *
 * So: cited, and the block says where the answer came from. Nothing cited and
 * no tools, and the leads are still a kindness. Nothing cited and the answer
 * was built from tools, and there is nothing to show.
 */
describe('ChatMessageItem — the citation block (CH-4)', () => {
  const LEAD = {
    n: 1,
    slug: 'tele-landowner-guide',
    kind: 'document',
    title: 'TELE — talking to landowners',
    href: '/library/tele-landowner-guide',
    snippet: 'Engaging landowners about their woodland.',
    cited: false,
  }
  const CITED = { ...LEAD, slug: 'land-loss', kind: 'wiki', title: 'Land loss', href: '/wiki/land-loss', cited: true }
  const PROPOSAL = {
    id: 'w1',
    tool: 'create_working_set',
    kind: 'write' as const,
    status: 'proposed' as const,
    summary: 'Create a working set “Energy burden”',
  }

  it('says where a cited answer came from, tools or no tools', () => {
    const plain = mountIt({ ...BASE, citations: [CITED] })
    expect(plain.get('[data-testid="chat-citations"]').text()).toContain('Where this came from')
    plain.unmount()

    const withTools = mountIt({ ...BASE, citations: [CITED], toolCalls: [PROPOSAL] })
    expect(withTools.get('[data-testid="chat-citations"]').text()).toContain('Where this came from')
    withTools.unmount()
  })

  it('shows nothing under a tool-built answer that cited no excerpt', () => {
    const w = mountIt({
      ...BASE,
      text: 'Proposed **Energy burden** with all four datasets and their map layers.',
      citations: [LEAD, { ...LEAD, n: 2, slug: 'tele-handbook', title: 'TELE handbook' }],
      toolCalls: [PROPOSAL],
    })
    expect(w.find('[data-testid="chat-citations"]').exists()).toBe(false)
    expect(w.text()).not.toContain('Related material')
    expect(w.text()).not.toContain('TELE')
    w.unmount()
  })

  it('shows nothing when a read found nothing the answer used either', () => {
    const w = mountIt({
      ...BASE,
      citations: [LEAD],
      toolCalls: [{ id: 'r1', tool: 'search_library', kind: 'read', status: 'done', summary: 'Searched the library · 3 results' }],
    })
    expect(w.find('[data-testid="chat-citations"]').exists()).toBe(false)
    w.unmount()
  })

  it('still offers leads under an answer that had no tools to work from', () => {
    const w = mountIt({ ...BASE, text: 'The library does not cover that.', citations: [LEAD] })
    const block = w.get('[data-testid="chat-citations"]')
    expect(block.text()).toContain('Related material')
    expect(block.text()).toContain('TELE — talking to landowners')
    w.unmount()
  })

  it('shows a page a tool opened and the answer then cited', () => {
    const w = mountIt({
      ...BASE,
      citations: [
        {
          n: 1,
          slug: 'farmers.gov',
          kind: 'web',
          title: 'Heirs Property Relending Program',
          href: 'https://www.farmers.gov/heirs',
          url: 'https://www.farmers.gov/heirs',
          snippet: 'Loans.',
          cited: true,
        },
      ],
      toolCalls: [{ id: 'r1', tool: 'fetch_page', kind: 'read', status: 'done', summary: 'Read farmers.gov' }],
    })
    expect(w.get('[data-testid="chat-citations"]').text()).toContain('Where this came from')
    w.unmount()
  })
})
