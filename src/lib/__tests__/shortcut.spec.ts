import { describe, it, expect } from 'vitest'
import { shortcut } from '../shortcut'

describe('shortcut', () => {
  it('names the key on the reader’s own keyboard', () => {
    expect(shortcut('K', true)).toBe('⌘K')
    expect(shortcut('K', false)).toBe('Ctrl K')
  })
})
