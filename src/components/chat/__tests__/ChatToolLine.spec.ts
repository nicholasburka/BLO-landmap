import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount } from '@vue/test-utils'
import { readStyles, ruleFor } from '@/testing/sfcStyles'
import ChatToolLine from '../ChatToolLine.vue'
import type { ChatToolCall } from '@/lib/libraryChat'

/**
 * P16-13 — a running line says how long it has been running, and its dot
 * pulses while it waits. Fake timers throughout: the wire never carries a
 * started-at, so the clock is this component's own, started the moment it
 * first sees `status: 'running'`.
 */

const CALL: ChatToolCall = {
  id: 'c1',
  tool: 'search_library',
  kind: 'read',
  status: 'running',
  summary: 'Searched the library for “Shelby”',
}

const mountIt = (call: ChatToolCall) => mount(ChatToolLine, { props: { call } })

describe('ChatToolLine — the running dot pulses (P16-13)', () => {
  const css = readStyles('src/components/chat/ChatToolLine.vue')

  it('animates the running dot', () => {
    expect(ruleFor(css, '.tool-dot.running')).toMatch(/animation:\s*\S/)
  })

  it('turns the animation off under prefers-reduced-motion, on the same selector', () => {
    expect(css).toContain('prefers-reduced-motion')
    const reduced = css.slice(css.indexOf('prefers-reduced-motion'))
    expect(reduced).toContain('.tool-dot.running')
    expect(reduced).toMatch(/animation:\s*none/)
  })
})

describe('ChatToolLine — elapsed time on a running line (P16-13)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('shows nothing for the first three seconds', async () => {
    const w = mountIt(CALL)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(w.find('[data-testid="chat-tool-elapsed"]').exists()).toBe(false)
  })

  it('shows elapsed seconds from three seconds on, updated once a second', async () => {
    const w = mountIt(CALL)
    await vi.advanceTimersByTimeAsync(3_000)
    expect(w.get('[data-testid="chat-tool-elapsed"]').text()).toContain('3')

    await vi.advanceTimersByTimeAsync(4_000)
    expect(w.get('[data-testid="chat-tool-elapsed"]').text()).toContain('7')
  })

  it('stops and hides the clock once the call finishes', async () => {
    const w = mountIt(CALL)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(w.find('[data-testid="chat-tool-elapsed"]').exists()).toBe(true)

    await w.setProps({ call: { ...CALL, status: 'done', summary: 'Searched the library for “Shelby” · 6 results' } })
    expect(w.find('[data-testid="chat-tool-elapsed"]').exists()).toBe(false)

    // The clock really stopped, not just the display: a late tick must not
    // revive it.
    await vi.advanceTimersByTimeAsync(10_000)
    expect(w.find('[data-testid="chat-tool-elapsed"]').exists()).toBe(false)
  })

  it('stops the clock on unmount, leaking no interval', async () => {
    const clearSpy = vi.spyOn(globalThis, 'clearInterval')
    const w = mountIt(CALL)
    await vi.advanceTimersByTimeAsync(3_000)
    w.unmount()
    expect(clearSpy).toHaveBeenCalled()
  })

  it('shows no clock at all for a call that is not running', () => {
    const w = mountIt({ ...CALL, status: 'done', summary: 'done' })
    expect(w.find('[data-testid="chat-tool-elapsed"]').exists()).toBe(false)
  })
})

describe('ChatToolLine — names, not ids', () => {
  const done: ChatToolCall = { ...CALL, status: 'done', summary: 'Read “EPA-regulated sites” for 2 counties', ref: 'internal-regulated-sites-county' }

  it('keeps the id to the hover', () => {
    const w = mountIt(done)
    expect(w.text()).not.toContain('internal-')
    expect(w.get('.tool-text').attributes('title')).toBe('internal-regulated-sites-county')
  })

  it('says how many identical calls it stands for', () => {
    const w = mount(ChatToolLine, { props: { call: done, times: 2 } })
    expect(w.get('[data-testid="chat-tool-summary"]').text()).toBe('Read “EPA-regulated sites” for 2 counties · 2 times')
  })
})
