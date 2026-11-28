import { describe, it, expect } from 'vitest'
import {
  TurnReferences,
  appPathOf,
  refTo,
  renderListForModel,
  restoreReferences,
} from './reference.js'

/**
 * P16-26 — one way to refer to a thing.
 *
 * The form itself, the list rendering the model reads, the index of what a
 * turn touched, and the pass that puts back a link the model dropped. Pure
 * functions: no database, no model, no bucket.
 */

/** A `search_library` result, as `mcpTools.ts` returns one (trimmed to the
 *  fields that matter here, with the shapes kept exactly). */
const SEARCH_RESULT = {
  query: 'heirs property',
  count: 2,
  results: [
    {
      slug: 'heirs-property-research',
      kind: 'dataset',
      title: 'Heirs’ Property Research',
      category: 'land',
      organization: 'usda',
      organizationLabel: 'USDA · Forest Service',
      shape: 'records',
      coverage: 'state',
      coverageLabel: 'Georgia',
      coverageStates: ['GA'],
      status: 'published',
      tags: ['land', 'heirs'],
      description: 'Who owns land without clear title, by county.',
      whatItAnswers: 'How many parcels in a county lack clear title?',
      dates: { covers: '2019-2023', published: '2021-05-01', fetched: '' },
      href: '/library/heirs-property-research',
      updatedAt: '2024-01-02T00:00:00Z',
    },
    {
      slug: 'water-sources-brief',
      kind: 'wiki',
      title: 'Water sources brief',
      description: 'Where the water data comes from.',
      href: '/wiki/water-sources-brief',
      dates: { covers: '', published: '', fetched: '' },
    },
  ],
}

describe('the form (P16-26)', () => {
  it('is a markdown link: the title as text, the in-app path as href', () => {
    expect(refTo('Water sources brief', '/wiki/water-sources-brief')).toBe(
      '[Water sources brief](/wiki/water-sources-brief)',
    )
    expect(refTo('Land Loss Prevention Project', '/library/organizations?row=llpp')).toBe(
      '[Land Loss Prevention Project](/library/organizations?row=llpp)',
    )
  })

  it('escapes the brackets that would end the link text early', () => {
    expect(refTo('ACS [2023]', '/library/acs')).toBe('[ACS \\[2023\\]](/library/acs)')
  })

  it('is nothing at all for a thing with no title or no in-app path', () => {
    expect(refTo('', '/wiki/x')).toBe('')
    expect(refTo('A page', '')).toBe('')
    expect(refTo('A page', 'https://example.org/page')).toBe('')
    expect(refTo('A page', '//evil.example')).toBe('')
    expect(refTo('A page', '/\\evil.example')).toBe('')
  })

  it('reads an absolute link to our OWN app back as its path', () => {
    expect(appPathOf('https://blo.example/wiki/x', 'https://blo.example')).toBe('/wiki/x')
    expect(appPathOf('https://blo.example/wiki/x', 'https://blo.example/')).toBe('/wiki/x')
    // Another origin stays external however the path reads.
    expect(appPathOf('https://evil.example/wiki/x', 'https://blo.example')).toBe('')
    expect(appPathOf('/wiki/x')).toBe('/wiki/x')
  })
})

describe('a list the model reads (P16-26)', () => {
  it('renders each hit as a line beginning with its reference', () => {
    const text = renderListForModel(SEARCH_RESULT)!
    const lines = text.split('\n')
    expect(lines[0]).toBe('query: heirs property · count: 2')
    expect(lines[2]).toBe(
      '1. [Heirs’ Property Research](/library/heirs-property-research) — dataset · Who owns land without clear title, by county.',
    )
    expect(text).toContain('2. [Water sources brief](/wiki/water-sources-brief) — wiki · Where the water data comes from.')
    expect(text).not.toContain('{')
  })

  it('keeps every other field, flattened, so nothing the tool promises is dropped', () => {
    const text = renderListForModel(SEARCH_RESULT)!
    expect(text).toContain('slug: heirs-property-research')
    expect(text).toContain('organizationLabel: USDA · Forest Service')
    expect(text).toContain('coverageStates: GA')
    expect(text).toContain('whatItAnswers: How many parcels in a county lack clear title?')
    expect(text).toContain('dates.covers: 2019-2023')
    expect(text).toContain('dates.published: 2021-05-01')
    // '' means nobody wrote one, which is what leaving it out says too.
    expect(text).not.toContain('dates.fetched')
  })

  it('uses the result’s own `ref` field verbatim when it carries one', () => {
    const text = renderListForModel({
      results: [{ title: 'Water sources brief', href: '/wiki/water-sources-brief', ref: '[Water sources brief](/wiki/water-sources-brief)', kind: 'wiki' }],
    })!
    expect(text).toBe('1. [Water sources brief](/wiki/water-sources-brief) — wiki')
  })

  it('renders a row hit the same way, since a row carries a title and an href too', () => {
    const text = renderListForModel({
      query: 'land loss',
      count: 1,
      results: [
        {
          kind: 'row',
          title: 'Land Loss Prevention Project',
          dataset: 'organizations',
          snippet: 'Legal aid for heirs’ property in North Carolina.',
          href: '/library/organizations?row=llpp',
        },
      ],
    })!
    expect(text).toContain('1. [Land Loss Prevention Project](/library/organizations?row=llpp) — row · Legal aid')
    expect(text).toContain('dataset: organizations')
  })

  it('reads a saved view’s `name` as its title', () => {
    const text = renderListForModel({ count: 1, views: [{ slug: 'tn-targets', name: 'TN targets', href: '/?view=tn-targets' }] })!
    expect(text).toContain('1. [TN targets](/?view=tn-targets)')
    expect(text).toContain('slug: tn-targets')
  })

  it('goes back as JSON whole rather than drop a field it cannot write out', () => {
    // A place report carries TWO lists of things; rendering one as lines
    // would leave the other with nowhere to go.
    expect(
      renderListForModel({
        place: 'Shelby County, TN',
        sources: [{ title: 'Parcels', href: '/library/parcels' }],
        queries: [{ title: 'Parcels in Shelby', href: '/library/parcels/data?state=TN' }],
      }),
    ).toBeNull()
    // And an item with a list of objects inside it, or an object two deep.
    expect(
      renderListForModel({ results: [{ title: 'A view', href: '/views/a', layers: [{ id: 'pct_black', weight: 1 }] }] }),
    ).toBeNull()
    expect(
      renderListForModel({ results: [{ title: 'A page', href: '/wiki/a', meta: { dates: { covers: '2019' } } }] }),
    ).toBeNull()
    // A list of plain values inside an item is fine — it joins.
    expect(renderListForModel({ results: [{ title: 'A page', href: '/wiki/a', tags: ['land', 'water'] }] })).toContain(
      'tags: land, water',
    )
  })

  it('leaves a result that is not a list of things to JSON', () => {
    // query_dataset: rows carry no href, so the rows are not references.
    expect(renderListForModel({ slug: 'organizations', rowCount: 2, rows: [{ Organization: 'Black Farmer Fund' }], href: '/library/organizations' })).toBeNull()
    // One thing, not a list.
    expect(renderListForModel({ title: 'Water sources brief', href: '/wiki/water-sources-brief' })).toBeNull()
    // Nothing found: the count IS the answer, and there is no line to write.
    expect(renderListForModel({ query: 'x', count: 0, results: [] })).toBeNull()
    expect(renderListForModel('a page of text')).toBeNull()
    expect(renderListForModel(null)).toBeNull()
  })

  it('is smaller than the JSON it replaces', () => {
    const rendered = renderListForModel(SEARCH_RESULT)!
    // Measured: about 57% of the pretty-printed JSON on this fixture, and
    // the saving grows with the fields a real hit carries.
    expect(rendered.length).toBeLessThan(JSON.stringify(SEARCH_RESULT, null, 2).length * 0.7)
  })
})

describe('what a turn touched (P16-26)', () => {
  it('finds every title and href inside a tool result, however it is nested', () => {
    const refs = new TurnReferences()
    refs.rememberIn(SEARCH_RESULT)
    expect(refs.targets()).toEqual([
      { title: 'Heirs’ Property Research', href: '/library/heirs-property-research' },
      { title: 'Water sources brief', href: '/wiki/water-sources-brief' },
    ])
  })

  it('keeps the first href for a title and ignores what cannot be referred to', () => {
    const refs = new TurnReferences()
    refs.remember('Water sources brief', '/wiki/water-sources-brief')
    refs.remember('Water sources brief', '/wiki/somewhere-else')
    refs.remember('GA', '/library/ga') // too short to match prose safely
    refs.remember('Census table', 'https://data.census.gov/table') // off-site
    expect(refs.targets()).toEqual([{ title: 'Water sources brief', href: '/wiki/water-sources-brief' }])
  })

  it('orders the longest title first, so the fullest name wins', () => {
    const refs = new TurnReferences()
    refs.remember('Water sources', '/library/water-sources')
    refs.remember('Water sources brief', '/wiki/water-sources-brief')
    expect(refs.targets().map(t => t.title)).toEqual(['Water sources brief', 'Water sources'])
  })

  it('survives a result that points at itself', () => {
    const cyclic: Record<string, unknown> = { title: 'A page', href: '/wiki/a-page' }
    cyclic.self = cyclic
    const refs = new TurnReferences()
    refs.rememberIn(cyclic)
    expect(refs.size).toBe(1)
  })
})

describe('the restore pass (P16-26)', () => {
  const targets = [
    { title: 'Homesteading Fact Manual', href: '/library/homesteading-fact-manual' },
    { title: 'Water sources brief', href: '/wiki/water-sources-brief' },
  ]

  it('links an exact title the model named and did not link', () => {
    const { text, added } = restoreReferences('The Homesteading Fact Manual is the canonical source.', targets)
    expect(text).toBe('The [Homesteading Fact Manual](/library/homesteading-fact-manual) is the canonical source.')
    expect(added).toBe(1)
  })

  it('links a title at most once, however often it is said', () => {
    const { text, added } = restoreReferences(
      'The Homesteading Fact Manual says so. The Homesteading Fact Manual is from 1998.',
      targets,
    )
    expect(added).toBe(1)
    expect(text.match(/\]\(\/library\/homesteading-fact-manual\)/g)).toHaveLength(1)
    expect(text).toContain('The Homesteading Fact Manual is from 1998.')
  })

  it('leaves a title the model already linked alone, and is idempotent', () => {
    const once = restoreReferences('See [the manual](/library/homesteading-fact-manual) and the Water sources brief.', targets)
    expect(once.added).toBe(1)
    const twice = restoreReferences(once.text, targets)
    expect(twice.added).toBe(0)
    expect(twice.text).toBe(once.text)
  })

  it('never links inside an existing link, a code span, a fenced block, a heading or a URL', () => {
    const answer = [
      '# Homesteading Fact Manual',
      '',
      'Already linked: [Homesteading Fact Manual](/library/homesteading-fact-manual).',
      'In code: `Homesteading Fact Manual`.',
      '',
      '```',
      'Homesteading Fact Manual',
      '```',
      '',
      'In an address: https://example.org/Homesteading Fact Manual',
    ].join('\n')
    const { text, added } = restoreReferences(answer, targets)
    expect(added).toBe(0)
    expect(text).toBe(answer)
  })

  it('is exact and case-sensitive, and matches whole words only', () => {
    expect(restoreReferences('the homesteading fact manual says so', targets).added).toBe(0)
    expect(restoreReferences('the Homesteading Fact Manuals say so', targets).added).toBe(0)
    // A possessive is not part of the title, so the title still matches.
    const possessive = restoreReferences('The Homesteading Fact Manual’s table 4 says so', targets)
    expect(possessive.added).toBe(1)
    expect(possessive.text).toContain('](/library/homesteading-fact-manual)’s table 4')
  })

  it('never links a title this turn did not touch', () => {
    const { text, added } = restoreReferences('The Georgia Heirs Property Law Center does this work.', targets)
    expect(added).toBe(0)
    expect(text).toBe('The Georgia Heirs Property Law Center does this work.')
  })

  it('links several things in one answer, counting each', () => {
    const { text, added } = restoreReferences(
      'I put the Homesteading Fact Manual beside the Water sources brief.',
      targets,
    )
    expect(added).toBe(2)
    expect(text).toBe(
      'I put the [Homesteading Fact Manual](/library/homesteading-fact-manual) beside the [Water sources brief](/wiki/water-sources-brief).',
    )
  })

  it('prefers the longest title where two overlap, and does not link inside what it just added', () => {
    const overlapping = [
      { title: 'Water sources', href: '/library/water-sources' },
      { title: 'Water sources brief', href: '/wiki/water-sources-brief' },
    ]
    const { text, added } = restoreReferences('Read the Water sources brief first.', overlapping)
    expect(added).toBe(1)
    expect(text).toBe('Read the [Water sources brief](/wiki/water-sources-brief) first.')
  })

  it('changes nothing when there is nothing to change', () => {
    expect(restoreReferences('', targets)).toEqual({ text: '', added: 0 })
    expect(restoreReferences('An answer.', [])).toEqual({ text: 'An answer.', added: 0 })
  })
})
