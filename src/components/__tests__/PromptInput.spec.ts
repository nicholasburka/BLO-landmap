import { describe, it, expect, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import PromptInput from '../PromptInput.vue'
import type { ChatMessage } from '@/composables/useChat'

/**
 * MW-6's placeholder, which is the public map's one chance to say what the
 * reader is looking at.
 *
 * Nick's complaint was that the Ask bar "knew nothing about what was on
 * screen" — and the box said so, by offering two examples about somewhere
 * else. With layers on, it names them; with nothing on, the examples are
 * still the right prompt for a stranger's first question.
 */

const DEFAULT =
  "Ask about a place or the data — e.g., 'top 5 affordable counties' or 'Mecklenburg County'"

function mountInput(props: Record<string, unknown> = {}) {
  return mount(PromptInput, {
    props: {
      messages: [] as ChatMessage[],
      isThinking: false,
      chatError: null,
      activeTurnIndex: -1,
      sendMessage: vi.fn(async () => {}),
      clearConversation: vi.fn(),
      rewindToTurn: vi.fn(),
      ...props,
    },
  })
}

function placeholderOf(wrapper: ReturnType<typeof mountInput>): string {
  return wrapper.get('input.prompt-input').attributes('placeholder') ?? ''
}

describe('PromptInput — the placeholder (MW-6)', () => {
  it('keeps its two worked examples when the map has nothing to say', () => {
    expect(placeholderOf(mountInput())).toBe(DEFAULT)
  })

  it('names what is on screen when the host passes a summary', () => {
    const w = mountInput({ contextSummary: 'data centers (FracTracker)' })
    expect(placeholderOf(w)).toBe('Ask about data centers (FracTracker), or any place')
  })

  it('still offers any place, because the map is still the whole country', () => {
    const w = mountInput({ contextSummary: 'data centers, or Memphis Depot' })
    expect(placeholderOf(w)).toBe('Ask about data centers, or Memphis Depot, or any place')
  })

  it('treats an empty or blank summary as nothing on screen', () => {
    expect(placeholderOf(mountInput({ contextSummary: '' }))).toBe(DEFAULT)
    expect(placeholderOf(mountInput({ contextSummary: '   ' }))).toBe(DEFAULT)
  })

  it('follows the map: a summary arriving or going away reshapes the line', async () => {
    const w = mountInput()
    expect(placeholderOf(w)).toBe(DEFAULT)

    await w.setProps({ contextSummary: 'manufacturing concentration' })
    expect(placeholderOf(w)).toBe('Ask about manufacturing concentration, or any place')

    await w.setProps({ contextSummary: '' })
    expect(placeholderOf(w)).toBe(DEFAULT)
  })

  it('leaves the control’s own name alone — the label names the box, not the map', () => {
    const w = mountInput({ contextSummary: 'data centers' })
    expect(w.get('input.prompt-input').attributes('aria-label')).toBe(
      'Ask about a place or the data',
    )
  })

  it('leaves the two example chips exactly as they were', () => {
    const plain = mountInput().findAll('.prompt-chip').map(c => c.text())
    const withView = mountInput({ contextSummary: 'data centers' })
      .findAll('.prompt-chip')
      .map(c => c.text())
    expect(withView).toEqual(plain)
    expect(withView.length).toBeGreaterThan(0)
  })
})
