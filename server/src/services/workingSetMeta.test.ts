import { describe, it, expect } from 'vitest'
import {
  SELECTIONS_MAX,
  SELECTION_NAME_MAX,
  SELECTION_PLACES_MAX,
  SELECTION_RULE_MAX_BYTES,
  WORKING_SET_PURPOSE_MAX,
  clipPurpose,
  describeWorkingSet,
  patchSelection,
  putSelection,
  readWorkingSet,
  removeSelection,
  workingSetManifest,
  type Selection,
} from './workingSetMeta.js'

/**
 * The working-set manifest, read and written.
 *
 * This module is pure — no imports, no storage — so it takes no harness. It
 * had no test file before P11-1 added `framing` to it; the round-trip cases
 * below cover the new field and pin the tolerance rules the older fields
 * already relied on.
 */

const BASE = {
  title: 'Redevelopment dashboard',
  purpose: 'Where development is being pushed, and who absorbs it.',
  datasets: ['redevelopment-sites', 'cejst-county-burden'],
  layers: ['internal-redevelopment-sites', 'internal-cejst-county-burden'],
  sites: 'redevelopment-sites',
  savedBy: 'nick',
  savedById: 1,
  savedAt: '2026-10-13T00:00:00.000Z',
}

const FRAMING = {
  layers: [{ layerId: 'pct_Black', weight: 5, direction: 'higher_better' }],
  filters: [],
  limit: null,
  regionStates: ['MS'],
  viewport: { center: [-90.1, 32.3], zoom: 6 },
}

describe('a set carries its own framing (P11-1)', () => {
  it('round-trips a framing through read and write', () => {
    const doc = readWorkingSet({ ...BASE, framing: FRAMING }, 'redevelopment-dashboard')
    expect(doc.framing).toEqual(FRAMING)
    expect(workingSetManifest(doc).framing).toEqual(FRAMING)
  })

  it('treats an absent framing as absent, not as an empty one', () => {
    // The stated-absence rule `derived` already follows: a set written before
    // P11-1 must round-trip byte-identical, so the key cannot appear.
    const doc = readWorkingSet(BASE, 'redevelopment-dashboard')
    expect(doc.framing).toBeUndefined()
    expect('framing' in workingSetManifest(doc)).toBe(false)
  })

  it('drops a framing that is not an object rather than refusing the set', () => {
    // `readWorkingSet` is deliberately tolerant — a hand-edited manifest has
    // to keep opening. The ROUTE is where a bad framing gets refused with
    // something a person can act on.
    for (const bad of ['a string', 42, [], null, true]) {
      const doc = readWorkingSet({ ...BASE, framing: bad }, 'x')
      expect(doc.framing, `framing: ${JSON.stringify(bad)}`).toBeUndefined()
    }
  })

  it('preserves a framing verbatim, including keys it does not know', () => {
    // Same contract as `derived`: this module stores, it does not interpret.
    // A field added by a later phase must survive a read/write cycle.
    const odd = { ...FRAMING, somethingLater: { nested: true } }
    const doc = readWorkingSet({ ...BASE, framing: odd }, 'x')
    expect(workingSetManifest(doc).framing).toEqual(odd)
  })

  it('leaves the description alone — a framing is not a member', () => {
    const without = describeWorkingSet(readWorkingSet(BASE, 'x'))
    const with_ = describeWorkingSet(readWorkingSet({ ...BASE, framing: FRAMING }, 'x'))
    expect(with_).toBe(without)
  })
})

describe('the fields P11-1 had to not break', () => {
  it('still puts the anchor back when a manifest drops it from datasets', () => {
    const doc = readWorkingSet({ ...BASE, datasets: ['cejst-county-burden'] }, 'x')
    expect(doc.datasets[0]).toBe('redevelopment-sites')
  })

  it('still preserves derived verbatim', () => {
    const derived = [{ id: 'livability', analysis: { type: 'composite' } }]
    const doc = readWorkingSet({ ...BASE, derived }, 'x')
    expect(workingSetManifest(doc).derived).toEqual(derived)
  })
})

/** `n` distinct GEOID-shaped strings. */
const geoids = (n: number, from = 0) => Array.from({ length: n }, (_, i) => String(10000 + from + i))

const SHELBY = '47157'
const DESOTO = '28033'
const TUNICA = '28143'
const NOW = '2026-12-25T00:00:00.000Z'

const PLACES: Selection = {
  id: 'places',
  name: 'Marked places',
  places: [SHELBY, DESOTO],
  live: false,
  savedAt: '2026-12-01T00:00:00.000Z',
}

describe('a set holds places (PP-A1): the stored document', () => {
  it('round-trips a selection, rule and all', () => {
    const ruled = { ...PLACES, id: 'top-5', live: true, rule: { layers: [{ layerId: 'pct_Black' }], later: 1 } }
    const doc = readWorkingSet({ ...BASE, selections: [PLACES, ruled] }, 'x')
    expect(doc.selections).toEqual([PLACES, ruled])
    expect(workingSetManifest(doc).selections).toEqual([PLACES, ruled])
  })

  it('adds no key to a set that has none', () => {
    for (const selections of [undefined, [], 'junk', { id: 'places' }, [null, 4, {}]]) {
      const doc = readWorkingSet({ ...BASE, selections }, 'x')
      expect('selections' in doc).toBe(false)
      expect('selections' in workingSetManifest(doc)).toBe(false)
    }
    expect('selections' in workingSetManifest({ ...readWorkingSet(BASE, 'x'), selections: [] })).toBe(false)
  })

  it('drops what it cannot understand and keeps the rest', () => {
    const doc = readWorkingSet(
      {
        ...BASE,
        selections: [
          { id: 'Not A Slug', places: [SHELBY] },
          { id: 'places', name: '  ', places: [SHELBY, 47157, 'x', '4715', SHELBY, DESOTO], live: 'yes', rule: [] },
          { id: 'places', name: 'A second one under the same id', places: [TUNICA] },
          { id: 'long', name: 'n'.repeat(200), places: 'none', savedAt: 7 },
        ],
      },
      'x',
    )
    expect(doc.selections).toEqual([
      { id: 'places', name: 'Marked places', places: [SHELBY, DESOTO], live: false, savedAt: '' },
      { id: 'long', name: 'n'.repeat(SELECTION_NAME_MAX), places: [], live: false, savedAt: '' },
    ])
  })

  it('caps the list, the places and the size of a rule', () => {
    const many = Array.from({ length: SELECTIONS_MAX + 3 }, (_, i) => ({ ...PLACES, id: `s-${i}` }))
    expect(readWorkingSet({ ...BASE, selections: many }, 'x').selections).toHaveLength(SELECTIONS_MAX)
    const [big] = readWorkingSet(
      {
        ...BASE,
        selections: [
          { ...PLACES, places: geoids(SELECTION_PLACES_MAX + 5), rule: { x: 'y'.repeat(SELECTION_RULE_MAX_BYTES) } },
        ],
      },
      'x',
    ).selections!
    expect(big!.places).toHaveLength(SELECTION_PLACES_MAX)
    expect(big).not.toHaveProperty('rule')
  })
})

describe('editing a selection (PP-A1)', () => {
  const ok = (edit: ReturnType<typeof putSelection>) => {
    if (edit.error !== undefined) throw new Error(edit.error)
    return edit
  }

  it('puts: creates with a default name, then replaces only what is named', () => {
    const made = ok(putSelection([], 'places', { places: [SHELBY, SHELBY, DESOTO] }, NOW))
    expect(made).toMatchObject({ created: true, changed: true })
    expect(made.selection).toEqual({ ...PLACES, savedAt: NOW })
    const renamed = ok(putSelection(made.selections, 'places', { name: ' Finalists ' }, NOW))
    expect(renamed.selection).toMatchObject({ name: 'Finalists', places: [SHELBY, DESOTO] })
    expect(renamed.created).toBe(false)
  })

  it('patches by difference: remove, add on the end, then reorder', () => {
    const edit = ok(patchSelection([PLACES], 'places', { add: [TUNICA, SHELBY], remove: [DESOTO] }, NOW))
    expect(edit.selection.places).toEqual([SHELBY, TUNICA])
    expect(ok(patchSelection([PLACES], 'places', { order: [DESOTO, SHELBY] }, NOW)).selection.places).toEqual([
      DESOTO,
      SHELBY,
    ])
  })

  it('never loses or invents a place through a stale order', () => {
    const held = { ...PLACES, places: [SHELBY, DESOTO, TUNICA] }
    expect(ok(patchSelection([held], 'places', { order: [TUNICA, '01001'] }, NOW)).selection.places).toEqual([
      TUNICA,
      SHELBY,
      DESOTO,
    ])
  })

  it('makes the default selection on first use, and no other', () => {
    expect(ok(patchSelection([], 'places', { add: [SHELBY] }, NOW))).toMatchObject({
      created: true,
      selection: { name: 'Marked places', places: [SHELBY], live: false },
    })
    expect(patchSelection([], 'finalists', { add: [SHELBY] }, NOW)).toMatchObject({ missing: true })
  })

  it('says when nothing changed, and keeps the old stamp', () => {
    const edit = ok(patchSelection([PLACES], 'places', { add: [SHELBY], remove: [TUNICA] }, NOW))
    expect(edit.changed).toBe(false)
    expect(edit.selection).toEqual(PLACES)
  })

  it('keeps a rule through a hand edit, and stops following it', () => {
    const live = { ...PLACES, live: true, rule: { layers: [] } }
    expect(ok(patchSelection([live], 'places', { add: [TUNICA] }, NOW)).selection).toMatchObject({
      live: false,
      rule: { layers: [] },
    })
    // A rename is not a change of places.
    expect(ok(putSelection([live], 'places', { name: 'Top 2' }, NOW)).selection).toMatchObject({
      live: true,
      rule: { layers: [] },
    })
  })

  it('refuses with a sentence', () => {
    const refusals: [ReturnType<typeof putSelection>, string][] = [
      [putSelection([], 'Not A Slug', {}, NOW), 'not a selection id'],
      [putSelection([], 'a', { name: ' ' }, NOW), 'needs a name'],
      [putSelection([], 'a', { name: 7 }, NOW), 'needs a name'],
      [putSelection([], 'a', { name: 'n'.repeat(SELECTION_NAME_MAX + 1) }, NOW), 'at most 80 characters'],
      [putSelection([], 'a', { places: ['4715'] }, NOW), 'not a 5-digit county GEOID: "4715"'],
      [putSelection([], 'a', { places: [47157] }, NOW), 'not a 5-digit county GEOID: 47157'],
      [putSelection([], 'a', { places: SHELBY }, NOW), 'must be a list'],
      [putSelection([], 'a', { places: geoids(SELECTION_PLACES_MAX + 1) }, NOW), 'at most 1000 places'],
      [patchSelection([PLACES], 'places', {}, NOW), 'add, remove or reorder'],
      [patchSelection([PLACES], 'places', { add: ['x'] }, NOW), 'add: that is not'],
      [patchSelection([PLACES], 'places', { add: geoids(SELECTION_PLACES_MAX) }, NOW), 'at most 1000 places'],
      [removeSelection([PLACES], 'finalists'), 'no selection called'],
    ]
    for (const [edit, sentence] of refusals) expect(edit.error).toContain(sentence)
    const full = Array.from({ length: SELECTIONS_MAX }, (_, i) => ({ ...PLACES, id: `s-${i}` }))
    expect(putSelection(full, 'one-more', {}, NOW).error).toContain('at most 20 selections')
    expect(putSelection(full, 's-3', { name: 'Still editable' }, NOW).error).toBeUndefined()
  })
})

describe('clipPurpose', () => {
  it('ends an over-long description at a word, with an ellipsis, inside the cap', () => {
    const long = 'weighed '.repeat(80)
    const clipped = clipPurpose(long)
    expect(clipped.length).toBeLessThanOrEqual(WORKING_SET_PURPOSE_MAX)
    expect(clipped).toMatch(/weighed…$/)
  })

  it('repairs a stored text that was cut at the cap in the middle of a word', () => {
    const stored = `${'a'.repeat(WORKING_SET_PURPOSE_MAX - 6)} one g`
    expect(stored).toHaveLength(WORKING_SET_PURPOSE_MAX)
    expect(readWorkingSet({ ...BASE, purpose: stored }, 'x')?.purpose).toMatch(/ one…$/)
  })

  it('leaves a whole one alone, even when it is exactly the cap', () => {
    const whole = `${'b'.repeat(WORKING_SET_PURPOSE_MAX - 1)}.`
    expect(clipPurpose(whole)).toBe(whole)
    expect(clipPurpose('  Short.  ')).toBe('Short.')
  })
})
