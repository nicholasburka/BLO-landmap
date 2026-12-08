import { describe, expect, it } from 'vitest'
import {
  ALL_LABEL,
  EXTERNAL_SOURCE_LABEL,
  MAP_BADGE,
  OUR_ARCHIVE_LABEL,
  PUBLIC_MAP_LABEL,
  ROW_LABELS,
  WHERE_CHOICES,
  whereLabel,
} from '@/config/browseLabels'
import { SOURCE_BADGE } from '@/lib/libraryCatalog'
import { GROUPS } from '@/lib/search'
import { HELP_RECIPES } from '@/lib/helpRecipes'

/**
 * The browsers' words (UX audit 2026-11-27). These are decisions, not
 * defaults: Nick chose them on 2026-11-27. A change here is a vocabulary
 * change and should say so in its commit.
 */
describe('the browsers’ words', () => {
  it('pins the row headings', () => {
    expect(ROW_LABELS).toEqual({
      where: 'Where it lives',
      publisher: 'Publisher',
      topic: 'Topic',
      type: 'Type',
      geography: 'Geography',
      workingSet: 'Working set',
      purpose: 'Purpose',
      kind: 'Kind',
      covers: 'Data from',
    })
    expect(ALL_LABEL).toBe('All')
  })

  it('pins the three places a dataset can live, and the attribute that is not a fourth', () => {
    expect(WHERE_CHOICES.map(c => c.label)).toEqual(['Our archive', 'External source', 'Public map'])
    expect(WHERE_CHOICES.map(c => c.id)).toEqual(['held', 'indexed', 'layers'])
    expect(whereLabel('held')).toBe(OUR_ARCHIVE_LABEL)
    expect(whereLabel('layers')).toBe(PUBLIC_MAP_LABEL)
    expect(MAP_BADGE).toBe('Map')
  })

  it('calls a pointer at somebody else’s data an External source everywhere it is named', () => {
    expect(SOURCE_BADGE).toBe(EXTERNAL_SOURCE_LABEL)
    expect(GROUPS).toContain('External sources')
  })

  it('has the help recipes press the chips the page actually has', () => {
    const everything = HELP_RECIPES.flatMap(r => [r.title, ...r.steps]).join(' ')
    for (const gone of ['"Held"', '"Indexed"', '"Map layers"', 'Filter by readiness', 'Filter by what we hold']) {
      expect(everything).not.toContain(gone)
    }
    expect(everything).toContain(`"${OUR_ARCHIVE_LABEL}" under "${ROW_LABELS.where}"`)
    expect(everything).toContain(`"${PUBLIC_MAP_LABEL}" under "${ROW_LABELS.where}"`)
  })
})
