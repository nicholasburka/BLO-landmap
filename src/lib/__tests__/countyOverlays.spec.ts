import { describe, it, expect } from 'vitest'
import { fillAnchor } from '../countyOverlays'

const style = (...layers: { id: string; type: string; 'source-layer'?: string }[]) => ({ getStyle: () => ({ layers }) })
const land = { id: 'land', type: 'background' }
const road = { id: 'road-primary', type: 'line', 'source-layer': 'road' }
const border = { id: 'admin-1-boundary-bg', type: 'line', 'source-layer': 'admin' }
const label = { id: 'settlement-label', type: 'symbol', 'source-layer': 'place_label' }

describe('fillAnchor', () => {
  it('is the first boundary line, so a fill goes under borders and labels and over roads', () => {
    expect(fillAnchor(style(land, road, border, label))).toBe('admin-1-boundary-bg')
  })

  it('is the first label in a style with no boundaries', () => {
    expect(fillAnchor(style(land, road, label))).toBe('settlement-label')
  })

  it('is nothing in a bare style, which appends', () => {
    expect(fillAnchor(style(land))).toBeUndefined()
    expect(fillAnchor({ getStyle: () => null })).toBeUndefined()
  })
})
