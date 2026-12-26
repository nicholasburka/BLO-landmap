import { describe, it, expect } from 'vitest'
import { scoredTitle } from '@/lib/lensHeader'

describe('scoredTitle', () => {
  it('names two layers without their publishers', () => {
    expect(scoredTitle(['Fixed broadband at 100/20 Mbps (FCC BDC)', 'Fiber availability'])).toBe(
      'Fixed broadband at 100/20 Mbps + Fiber availability',
    )
  })

  it('counts the rest past two', () => {
    expect(scoredTitle(['A', 'B', 'C', 'D'])).toBe('A + B + 2 more')
  })

  it('keeps the parentheses that tell two layers apart', () => {
    expect(scoredTitle(['Broadband (FCC)', 'Broadband (Census)'])).toBe('Broadband (FCC) + Broadband (Census)')
  })
})
