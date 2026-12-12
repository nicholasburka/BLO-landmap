import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest'
import {
  browseQuery,
  browseReturnHref,
  facetsFor,
  facetsOf,
  groupRows,
  matchedFields,
  matchesAnyFilter,
  matchesFilter,
  matchesQuery,
  NONE_VALUE,
  queryNames,
  queryValue,
  readBrowseReturn,
  readStoredChoice,
  relevanceRank,
  rememberBrowseReturn,
  resolveChoice,
  writeStoredChoice,
  type GroupKey,
} from '../browse'

interface Row {
  title: string
  organization: string
  organizationLabel: string
}

const row = (title: string, organization: string, organizationLabel = organization): Row => ({
  title,
  organization,
  organizationLabel,
})

const byOrganization = (r: Row): GroupKey => ({ id: r.organization, label: r.organizationLabel || 'No organization' })

describe('groupRows (P6-3)', () => {
  it('groups rows by the key, counts them, and keeps the incoming order inside a group', () => {
    const groups = groupRows(
      [row('a', 'epa', 'US EPA'), row('b', 'usgs', 'USGS'), row('c', 'epa', 'US EPA')],
      byOrganization,
    )
    expect(groups.map(g => [g.id, g.label, g.count])).toEqual([
      ['epa', 'US EPA', 2],
      ['usgs', 'USGS', 1],
    ])
    expect(groups[0].rows.map(r => r.title)).toEqual(['a', 'c'])
  })

  it('sorts by count, then by name', () => {
    const groups = groupRows(
      [
        row('1', 'usgs', 'USGS'),
        row('2', 'epa', 'US EPA'),
        row('3', 'epa', 'US EPA'),
        row('4', 'fema', 'FEMA'),
        row('5', 'fema', 'FEMA'),
      ],
      byOrganization,
    )
    // Two twos: FEMA before US EPA on the name. USGS's one comes last.
    expect(groups.map(g => g.label)).toEqual(['FEMA', 'US EPA', 'USGS'])
  })

  it('keeps an unknown publisher as its own group, headed by its own text', () => {
    const groups = groupRows(
      [row('a', 'Memphis Horticulture Society'), row('b', 'epa', 'US EPA')],
      byOrganization,
    )
    expect(groups.map(g => g.label)).toEqual(['Memphis Horticulture Society', 'US EPA'])
    expect(groups.find(g => g.id === 'Memphis Horticulture Society')?.count).toBe(1)
  })

  it('puts the group for rows with no value last, however many are in it', () => {
    const groups = groupRows(
      [row('a', ''), row('b', ''), row('c', ''), row('d', 'epa', 'US EPA')],
      byOrganization,
    )
    expect(groups.map(g => [g.label, g.count])).toEqual([
      ['US EPA', 1],
      ['No organization', 3],
    ])
  })

  it('returns nothing for no rows', () => {
    expect(groupRows([], byOrganization)).toEqual([])
  })
})

describe('facetsOf (P6-3)', () => {
  it('counts each value in the same order the groups take, without the rows', () => {
    const facets = facetsOf([row('a', 'epa', 'US EPA'), row('b', 'epa', 'US EPA'), row('c', '')], byOrganization)
    expect(facets).toEqual([
      { id: 'epa', label: 'US EPA', count: 2 },
      { id: '', label: 'No organization', count: 1 },
    ])
  })
})

describe('matchesQuery (P6-3)', () => {
  it('matches when every word is found somewhere, in any order', () => {
    expect(matchesQuery('TELE landowner profiles — Georgia', 'georgia landowner')).toBe(true)
    expect(matchesQuery('TELE landowner profiles — Georgia', 'georgia alabama')).toBe(false)
  })

  it('is case-insensitive and ignores extra whitespace', () => {
    expect(matchesQuery('Superfund NPL sites', '  SUPERFUND   sites ')).toBe(true)
  })

  it('matches everything when the query is empty', () => {
    expect(matchesQuery('anything at all', '')).toBe(true)
    expect(matchesQuery('anything at all', '   ')).toBe(true)
  })
})

describe('matchesFilter (P6-3)', () => {
  it('lets everything through when nothing is chosen', () => {
    expect(matchesFilter('epa', '')).toBe(true)
    expect(matchesFilter('', '')).toBe(true)
  })

  it('matches one value exactly', () => {
    expect(matchesFilter('epa', 'epa')).toBe(true)
    expect(matchesFilter('usgs', 'epa')).toBe(false)
  })

  it('finds the rows with nothing at all under the "none" chip', () => {
    expect(matchesFilter('', NONE_VALUE)).toBe(true)
    expect(matchesFilter('epa', NONE_VALUE)).toBe(false)
  })
})

describe('the remembered choice (P6-3)', () => {
  const KEY = 'blo:test-group'

  beforeEach(() => {
    localStorage.clear()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('reads back what was written', () => {
    writeStoredChoice(KEY, 'topic')
    expect(readStoredChoice(KEY, ['organization', 'topic', 'type'], 'organization')).toBe('topic')
  })

  it('falls back when nothing was stored, or when the stored word is not one of the choices', () => {
    expect(readStoredChoice(KEY, ['organization', 'topic'], 'organization')).toBe('organization')
    localStorage.setItem(KEY, 'publisher')
    expect(readStoredChoice(KEY, ['organization', 'topic'], 'organization')).toBe('organization')
  })

  it('survives storage that throws — a private window is not an error page', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied')
    })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied')
    })
    expect(() => writeStoredChoice(KEY, 'topic')).not.toThrow()
    expect(readStoredChoice(KEY, ['organization', 'topic'], 'organization')).toBe('organization')
  })
})

describe('resolveChoice (P6-3)', () => {
  const ALLOWED = ['organization', 'topic', 'type']

  it('lets the URL win over what was remembered', () => {
    expect(resolveChoice('topic', 'type', ALLOWED, 'organization')).toBe('topic')
  })

  it('uses the remembered choice when the URL says nothing', () => {
    expect(resolveChoice('', 'type', ALLOWED, 'organization')).toBe('type')
  })

  it('falls back when neither is a choice we offer', () => {
    expect(resolveChoice('publisher', 'agency', ALLOWED, 'organization')).toBe('organization')
  })
})

describe('the URL keys (P6-3)', () => {
  it('reads one trimmed string out of a route query', () => {
    expect(queryValue({ q: ' superfund ' }, 'q')).toBe('superfund')
    expect(queryValue({ q: ['first', 'second'] }, 'q')).toBe('first')
    expect(queryValue({ q: null }, 'q')).toBe('')
    expect(queryValue({}, 'q')).toBe('')
  })

  it('writes only the keys that have something in them, so a bare page is a bare URL', () => {
    expect(browseQuery({ q: 'epa', topic: '', group: 'topic' })).toEqual({ q: 'epa', group: 'topic' })
    expect(browseQuery({ q: '', topic: '' })).toEqual({})
  })
})

describe('facetsFor — the chosen chip survives a combination that matches nothing (P6-22)', () => {
  const all = [row('EPA air', 'epa', 'US EPA'), row('EPA water', 'epa', 'US EPA'), row('BLO homestead', 'blo', 'Black Land Ownership (BLO)')]
  // What a search for "homestead" leaves: no EPA row survives.
  const filtered = [all[2]]

  it('counts off the filtered rows when the chosen value is still among them', () => {
    expect(facetsFor(all, all, byOrganization, 'epa')).toEqual([
      { id: 'epa', label: 'US EPA', count: 2 },
      { id: 'blo', label: 'Black Land Ownership (BLO)', count: 1 },
    ])
  })

  it('re-inserts the chosen value at a true count of zero, with its real label', () => {
    const facets = facetsFor(all, filtered, byOrganization, 'epa')
    expect(facets[0]).toEqual({ id: 'epa', label: 'US EPA', count: 0 })
    expect(facets.map(f => f.id)).toContain('blo')
  })

  it('never advertises a count the empty list would contradict', () => {
    const facets = facetsFor(all, [], byOrganization, 'epa')
    expect(facets).toEqual([{ id: 'epa', label: 'US EPA', count: 0 }])
  })

  it('leaves the facets alone when nothing is chosen', () => {
    expect(facetsFor(all, filtered, byOrganization, '')).toEqual(facetsOf(filtered, byOrganization))
  })

  it('handles the "has none" chip, which travels as NONE_VALUE but groups as an empty id', () => {
    const withBlank = [...all, row('orphan', '', '')]
    const facets = facetsFor(withBlank, [withBlank[2]], byOrganization, NONE_VALUE)
    expect(facets[0]).toEqual({ id: '', label: 'No organization', count: 0 })
  })

  it('falls back to the value itself when the whole set has never seen it', () => {
    const facets = facetsFor(all, [], byOrganization, 'ministry-of-nothing')
    expect(facets[0]).toEqual({ id: 'ministry-of-nothing', label: 'ministry-of-nothing', count: 0 })
  })
})

/**
 * P6-19: a facet a row can be under more than one of at once. Coverage is the
 * first — a table whose rows are in four states belongs under all four state
 * chips, because "what do we hold for Georgia?" has to find it.
 */
describe('a facet with several values per row (P6-19)', () => {
  interface Placed {
    title: string
    states: string[]
  }
  const placed = (title: string, ...states: string[]): Placed => ({ title, states })
  const byState = (r: Placed): GroupKey[] =>
    r.states.length ? r.states.map(code => ({ id: code, label: code })) : [{ id: '', label: 'No coverage' }]

  const ROWS = [placed('a', 'GA'), placed('b', 'GA', 'MS', 'TN'), placed('c', 'MS'), placed('d')]

  it('counts each VALUE, so one row can add to several chips', () => {
    expect(facetsOf(ROWS, byState)).toEqual([
      { id: 'GA', label: 'GA', count: 2 },
      { id: 'MS', label: 'MS', count: 2 },
      { id: 'TN', label: 'TN', count: 1 },
      // "Has none of these" is pinned last, as it is for a single-valued facet.
      { id: '', label: 'No coverage', count: 1 },
    ])
  })

  it('counts a row once per chip even when it repeats a value', () => {
    // A derivation that handed back the same state twice must not make a chip
    // bigger than the list it describes.
    expect(facetsOf([placed('a', 'GA', 'GA')], byState)).toEqual([{ id: 'GA', label: 'GA', count: 1 }])
  })

  it('still guarantees the chosen chip survives a combination matching nothing (P6-22)', () => {
    const facets = facetsFor(ROWS, [], byState, 'TN')
    expect(facets[0]).toEqual({ id: 'TN', label: 'TN', count: 0 })
  })

  it('reads `none` as the rows with no values at all', () => {
    const facets = facetsFor(ROWS, [], byState, NONE_VALUE)
    expect(facets[0]).toEqual({ id: '', label: 'No coverage', count: 0 })
  })

  it('matches a row on ANY of its values, which is what keeps a chip and its list one set', () => {
    expect(matchesAnyFilter(['GA', 'MS', 'TN'], 'MS')).toBe(true)
    expect(matchesAnyFilter(['GA', 'MS', 'TN'], 'AL')).toBe(false)
    // No filter is every row, in both shapes.
    expect(matchesAnyFilter([], '')).toBe(true)
    expect(matchesAnyFilter(['GA'], '')).toBe(true)
    // And a row with no values at all is the `none` row.
    expect(matchesAnyFilter([], NONE_VALUE)).toBe(true)
    expect(matchesAnyFilter(['GA'], NONE_VALUE)).toBe(false)
    expect(matchesAnyFilter([], 'GA')).toBe(false)
  })

  it('leaves every existing single-valued caller alone', () => {
    // The generalisation is in the chips only; one key per row still works and
    // still reads identically.
    expect(facetsOf([row('a', 'epa', 'US EPA'), row('b', 'epa', 'US EPA')], byOrganization)).toEqual([
      { id: 'epa', label: 'US EPA', count: 2 },
    ])
  })
})

/**
 * DP-A9: a search that reads seven fields has to be able to say which one
 * answered. "water" returned eighteen rows and six had the word nowhere a
 * reader could see it.
 */
describe('matchedFields (DP-A9)', () => {
  const FIELDS = [
    { label: 'name', text: 'TELE landowner profiles — Georgia' },
    { label: 'description', text: 'Water rights and well records' },
    { label: 'publisher', text: 'TELE (Yale / UMass)' },
    { label: 'topic', text: 'Land' },
  ]

  it('names the field the word was found in, in the row’s own reading order', () => {
    expect(matchedFields(FIELDS, 'water')).toEqual(['description'])
    expect(matchedFields(FIELDS, 'georgia')).toEqual(['name'])
    // Two fields hold "tele"; both are named, title first, because that is
    // the order the row hands them over in.
    expect(matchedFields(FIELDS, 'tele')).toEqual(['name', 'publisher'])
  })

  it('is case- and position-insensitive, like the search itself', () => {
    expect(matchedFields(FIELDS, 'WATER')).toEqual(['description'])
    expect(matchedFields(FIELDS, 'records')).toEqual(['description'])
  })

  it('names every field that answered a multi-word search, since the search is not a phrase match', () => {
    // `matchesQuery` is "every word somewhere in the row", so for two words no
    // single field need hold both — naming both is the honest answer.
    expect(matchesQuery(FIELDS.map(f => f.text).join(' '), 'georgia water')).toBe(true)
    expect(matchedFields(FIELDS, 'georgia water')).toEqual(['name', 'description'])
  })

  it('says nothing when there is no search, and nothing when nothing matched', () => {
    expect(matchedFields(FIELDS, '')).toEqual([])
    expect(matchedFields(FIELDS, '   ')).toEqual([])
    expect(matchedFields(FIELDS, 'transmission')).toEqual([])
  })

  it('skips a field with no text and never names one twice', () => {
    expect(matchedFields([{ label: 'description', text: '' }], 'water')).toEqual([])
    expect(
      matchedFields(
        [
          { label: 'name', text: 'water water' },
          { label: 'name', text: 'water' },
        ],
        'water',
      ),
    ).toEqual(['name'])
  })
})

/**
 * DP-C7: does a plain-word search name a whole value out of a vocabulary —
 * "water" names the Water topic; "water rights" names none of them, because
 * that is not what any entry is called.
 */
describe('queryNames (DP-C7)', () => {
  const TOPICS: GroupKey[] = [
    { id: 'water', label: 'Water' },
    { id: 'land', label: 'Land' },
    { id: 'economic', label: 'Jobs and income' },
  ]

  it('matches the whole query against a vocabulary entry’s id', () => {
    expect(queryNames('water', TOPICS)).toBe('water')
  })

  it('matches the whole query against a vocabulary entry’s label, case-insensitively', () => {
    expect(queryNames('Jobs and Income', TOPICS)).toBe('economic')
    expect(queryNames('JOBS AND INCOME', TOPICS)).toBe('economic')
  })

  it('matches nothing when the query is a substring, or more words than the name', () => {
    expect(queryNames('water rights', TOPICS)).toBe('')
    expect(queryNames('wat', TOPICS)).toBe('')
  })

  it('matches nothing for an empty or blank query', () => {
    expect(queryNames('', TOPICS)).toBe('')
    expect(queryNames('   ', TOPICS)).toBe('')
  })

  it('trims surrounding space before comparing', () => {
    expect(queryNames('  water  ', TOPICS)).toBe('water')
  })
})

/**
 * DP-C7: "title hits first, then description, then tags/columns" — the rank
 * is just the index of the first field (in the row's own reading order)
 * that answered the search.
 */
describe('relevanceRank (DP-C7)', () => {
  const FIELDS = [
    { label: 'name', text: 'Water wells' },
    { label: 'description', text: 'Groundwater levels by county' },
    { label: 'publisher', text: 'USGS' },
    { label: 'tags', text: 'water groundwater' },
  ]

  it('ranks a title hit ahead of a description hit', () => {
    expect(relevanceRank(FIELDS, 'wells')).toBe(0)
    expect(relevanceRank([FIELDS[1], FIELDS[0]], 'water')).toBe(0)
  })

  it('ranks by the first field that answers, not by how many do', () => {
    // "water" is in the title, the description AND the tags; the title wins.
    expect(relevanceRank(FIELDS, 'water')).toBe(0)
    // "groundwater" is only in the description and the tags; description wins.
    expect(relevanceRank(FIELDS, 'groundwater')).toBe(1)
  })

  it('ranks after every field when nothing matched, or there is no query', () => {
    expect(relevanceRank(FIELDS, 'transmission')).toBe(FIELDS.length)
    expect(relevanceRank(FIELDS, '')).toBe(FIELDS.length)
  })

  it('is case-insensitive, like the search itself', () => {
    expect(relevanceRank(FIELDS, 'WELLS')).toBe(0)
  })
})

/**
 * DP-A5: where a browse list was when somebody left it. "← Datasets" was a
 * hard link, so one press threw away the search, the chips, the grouping, the
 * order and the scroll.
 */
describe('the remembered place on a browse list (DP-A5)', () => {
  beforeEach(() => sessionStorage.clear())

  const place = { path: '/datasets?q=water&topic=water&group=topic', scrollY: 820, rowKey: 'dataset:wells' }

  it('round-trips the whole query, the scroll and the row that was pressed', () => {
    rememberBrowseReturn('/datasets', place)
    expect(readBrowseReturn('/datasets')).toEqual(place)
    expect(browseReturnHref('/datasets')).toBe(place.path)
  })

  it('falls back to the bare list when this tab has never been there', () => {
    expect(readBrowseReturn('/datasets')).toBeNull()
    expect(browseReturnHref('/datasets')).toBe('/datasets')
  })

  it('files each browser under its own route, so three lists do not overwrite each other', () => {
    rememberBrowseReturn('/datasets', place)
    rememberBrowseReturn('/docs', { path: '/docs?kind=wiki', scrollY: 0, rowKey: 'wiki:home' })
    expect(browseReturnHref('/datasets')).toBe(place.path)
    expect(browseReturnHref('/docs')).toBe('/docs?kind=wiki')
    expect(browseReturnHref('/analysis')).toBe('/analysis')
  })

  it('keeps only the newest place per list', () => {
    rememberBrowseReturn('/datasets', place)
    rememberBrowseReturn('/datasets', { path: '/datasets?q=land', scrollY: 10, rowKey: 'dataset:tele' })
    expect(browseReturnHref('/datasets')).toBe('/datasets?q=land')
  })

  it('refuses a remembered path that is not this list’s, so one browser cannot send you to another', () => {
    rememberBrowseReturn('/datasets', { ...place, path: '/docs?kind=wiki' })
    expect(readBrowseReturn('/datasets')).toBeNull()
    expect(browseReturnHref('/datasets')).toBe('/datasets')
  })

  it('survives junk in storage rather than throwing on the page', () => {
    sessionStorage.setItem('blo:browse-return', 'not json')
    expect(readBrowseReturn('/datasets')).toBeNull()
    sessionStorage.setItem('blo:browse-return', '["an array"]')
    expect(readBrowseReturn('/datasets')).toBeNull()
    // A half-written entry reads as far as it can and defaults the rest.
    sessionStorage.setItem('blo:browse-return', JSON.stringify({ '/datasets': { path: '/datasets?q=x' } }))
    expect(readBrowseReturn('/datasets')).toEqual({ path: '/datasets?q=x', scrollY: 0, rowKey: '' })
  })

  it('swallows a browser that refuses storage outright (a private window)', () => {
    const broken = {
      getItem: () => {
        throw new Error('denied')
      },
      setItem: () => {
        throw new Error('denied')
      },
    }
    vi.stubGlobal('sessionStorage', broken)
    expect(() => rememberBrowseReturn('/datasets', place)).not.toThrow()
    expect(readBrowseReturn('/datasets')).toBeNull()
    vi.unstubAllGlobals()
  })
})
