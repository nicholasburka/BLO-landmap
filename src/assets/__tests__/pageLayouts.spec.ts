import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { mediaBlock, readStyles, ruleFor } from '@/testing/sfcStyles'

/**
 * The two page layouts (2026-12-28).
 *
 * The left edge used to move on every click: home was 900px wide, Datasets
 * 820, a dataset 680, a wiki page 720, a layer 1000. Every page is now one of
 * two layouts and the numbers are in base.css alone. The shrink guard each
 * page used to repeat (P5-60: a flex item's minimum width is its widest table)
 * is the shared rule's, so it is checked there.
 */
const BASE = readFileSync('src/assets/base.css', 'utf8')
const source = (file: string) => readFileSync(file, 'utf8')

const READING = [
  'KnowledgeBaseView', 'DatasetsView', 'LibraryEntryView', 'DocsView', 'WikiPageView', 'AnalysisView',
  'SearchView', 'NewView', 'SetsView', 'AccountView', 'PlaceView', 'LayerAboutView', 'ChatContextView',
].map(view => `src/views/${view}.vue`)
const WORKSPACE = ['src/views/CompareView.vue', 'src/components/WorkingSetWorkspace.vue']

describe('the two page layouts', () => {
  it('puts every reading page on the reading column', () => {
    for (const file of READING) expect(source(file), file).toMatch(/blo-page[" ][\s\S]*blo-page-reading/)
  })

  it('puts the working pages on the workspace', () => {
    for (const file of WORKSPACE) expect(source(file), file).toMatch(/blo-page[" ][\s\S]*blo-page-workspace/)
  })

  it('writes no page width or page padding in a view', () => {
    for (const file of [...READING, ...WORKSPACE, 'src/views/ChatView.vue']) {
      const css = readStyles(file)
      for (const [, selector, body] of css.matchAll(/(\.[\w-]+-(?:view|panel|cols|workspace|stack)) \{([^}]*)\}/g)) {
        expect(body, `${file} ${selector}`).not.toMatch(/max-width: \d+px/)
        if (selector.endsWith('-view')) expect(body, `${file} ${selector}`).not.toMatch(/padding: [^;]*\d+px 20px/)
      }
    }
  })

  it('lets a page shrink below its widest table, and scroll nothing sideways', () => {
    expect(ruleFor(BASE, '.blo-page')).toContain('min-width: 0')
    expect(ruleFor(BASE, '.blo-page')).toContain('max-width: 100%')
    expect(BASE).toMatch(/\.blo-page-reading,\s*\.blo-page-workspace \{[^}]*min-width: 0/)
    expect(ruleFor(BASE, '.blo-page-reading')).toContain('max-width: var(--blo-reading-width)')
  })

  it('hides folded filters on a phone only', () => {
    expect(ruleFor(mediaBlock(BASE, 640), '.blo-filters--closed')).toContain('display: none')
  })
})
