import { describe, it, expect, afterEach, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import ClampedText from '../ClampedText.vue'

/** jsdom lays nothing out, so the two heights are given. */
function heights(full: number, box: number): void {
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(full)
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(box)
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('ClampedText', () => {
  it('offers More only when something is cut, and the whole text on a press', async () => {
    heights(120, 44)
    const w = mount(ClampedText, { slots: { default: 'A long description.' } })
    await nextTick()
    const more = w.get('[data-testid="clamped-more"]')
    expect(more.text()).toBe('More')
    expect(more.attributes('aria-expanded')).toBe('false')
    await more.trigger('click')
    expect(w.classes()).toContain('clamped--open')
    expect(more.text()).toBe('Less')
  })

  it('offers nothing for a text that fits', async () => {
    heights(44, 44)
    const w = mount(ClampedText, { slots: { default: 'Short.' } })
    await nextTick()
    expect(w.find('[data-testid="clamped-more"]').exists()).toBe(false)
  })
})
