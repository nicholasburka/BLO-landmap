import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'

/**
 * The set you are working in (DP-B5).
 *
 * The two routes are faked and **everything else is the real composable** —
 * what is merged, what is reported back, and the one rule the whole ticket
 * turns on: adding a `~measure` adds its PARENT DATASET too, because a set
 * drawing `internal-hospitals~count` while holding nothing is a set whose
 * member list cannot explain its own map.
 */

vi.mock('@/lib/workingSets', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/workingSets')>()),
  fetchProfilePrefs: vi.fn(),
  fetchWorkingSetRows: vi.fn(),
  setCurrentSet: vi.fn(),
  clearCurrentSet: vi.fn(),
  updateWorkingSet: vi.fn(),
  createWorkingSet: vi.fn(),
}))

const userRef = ref<{ username: string; role: 'admin' | 'internal' } | null>({
  username: 'maria',
  role: 'internal',
})
let authReady: Promise<void> = Promise.resolve()
vi.mock('@/composables/useAuth', () => ({
  useAuth: () => ({ internalUser: userRef, internalAuthReady: authReady }),
  registerLogoutHook: vi.fn(),
}))

import {
  addToSetLine,
  clearCurrentSet,
  createWorkingSet,
  datasetSlugForLayer,
  fetchProfilePrefs,
  fetchWorkingSetRows,
  mergeMembers,
  pickableSets,
  setCurrentSet,
  updateWorkingSet,
  type WorkingSetRow,
} from '@/lib/workingSets'
import { useCurrentSet, resetCurrentSetForTests } from '@/composables/useCurrentSet'

const mockedPrefs = vi.mocked(fetchProfilePrefs)
const mockedRows = vi.mocked(fetchWorkingSetRows)
const mockedChoose = vi.mocked(setCurrentSet)
const mockedClear = vi.mocked(clearCurrentSet)
const mockedUpdate = vi.mocked(updateWorkingSet)
const mockedCreate = vi.mocked(createWorkingSet)

function row(over: Partial<WorkingSetRow> = {}): WorkingSetRow {
  return {
    slug: 'infrastructure-access',
    name: 'Infrastructure access',
    purpose: 'What bears on siting',
    description: '',
    datasets: ['drinking-water'],
    layers: ['internal-drinking-water'],
    sites: null,
    derivedCount: 0,
    savedBy: 'maria',
    savedAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-10T00:00:00.000Z',
    views: [],
    status: 'draft',
    owner: 'maria',
    ...over,
  } as WorkingSetRow
}

beforeEach(() => {
  vi.clearAllMocks()
  resetCurrentSetForTests()
  userRef.value = { username: 'maria', role: 'internal' }
  mockedPrefs.mockResolvedValue({ currentSet: null })
  mockedRows.mockResolvedValue([])
  mockedChoose.mockResolvedValue('saved')
  mockedClear.mockResolvedValue('saved')
})

describe('load', () => {
  it('reads the pref and the list once, however many components ask', async () => {
    mockedPrefs.mockResolvedValue({ currentSet: 'infrastructure-access' })
    mockedRows.mockResolvedValue([row()])
    const a = useCurrentSet()
    const b = useCurrentSet()
    await Promise.all([a.load(), b.load(), a.load()])
    expect(mockedPrefs).toHaveBeenCalledTimes(1)
    expect(mockedRows).toHaveBeenCalledTimes(1)
    expect(a.current.value?.name).toBe('Infrastructure access')
    // The singleton: the second caller is looking at the same state.
    expect(b.current.value?.slug).toBe('infrastructure-access')
    expect(a.ready.value).toBe(true)
  })

  it('asks nothing at all when nobody is logged in, and settles anyway', async () => {
    userRef.value = null
    const set = useCurrentSet()
    await set.load()
    expect(mockedPrefs).not.toHaveBeenCalled()
    expect(set.ready.value).toBe(true)
    expect(set.current.value).toBeNull()
  })

  it('asked before the session is known, waits for it rather than settling on no set', async () => {
    userRef.value = null
    let answer = () => {}
    authReady = new Promise(resolve => (answer = resolve))
    mockedPrefs.mockResolvedValue({ currentSet: 'infrastructure-access' })
    mockedRows.mockResolvedValue([row()])
    const set = useCurrentSet()
    const loads = [set.load(), set.load()]
    await Promise.resolve()
    expect(set.ready.value).toBe(false)

    userRef.value = { username: 'maria', role: 'internal' }
    answer()
    await Promise.all(loads)
    expect(set.current.value?.name).toBe('Infrastructure access')
    expect(mockedPrefs).toHaveBeenCalledTimes(1)
  })

  it('a pref naming a set this reader can no longer see is no current set', async () => {
    mockedPrefs.mockResolvedValue({ currentSet: 'archived-thing' })
    mockedRows.mockResolvedValue([row()])
    const set = useCurrentSet()
    await set.load()
    expect(set.currentSlug.value).toBe('archived-thing')
    expect(set.current.value).toBeNull()
  })

  it('a list that fails leaves a readable page rather than an error', async () => {
    mockedRows.mockRejectedValue(new Error('bucket down'))
    const set = useCurrentSet()
    await expect(set.load()).resolves.toBeUndefined()
    expect(set.ready.value).toBe(true)
    expect(set.sets.value).toEqual([])
  })
})

describe('choose and clear', () => {
  it('saves the preference and the bar follows', async () => {
    mockedRows.mockResolvedValue([row()])
    const set = useCurrentSet()
    await set.load()
    expect(await set.choose('infrastructure-access')).toBe(true)
    expect(mockedChoose).toHaveBeenCalledWith('infrastructure-access')
    expect(set.current.value?.name).toBe('Infrastructure access')
  })

  it('re-reads the list for a set it had never heard of', async () => {
    const set = useCurrentSet()
    await set.load()
    mockedRows.mockResolvedValue([row({ slug: 'from-a-link', name: 'From a link' })])
    expect(await set.choose('from-a-link')).toBe(true)
    expect(set.current.value?.name).toBe('From a link')
  })

  it('reports false, not an error, when the deployment has no prefs route', async () => {
    mockedChoose.mockResolvedValue('unavailable')
    const set = useCurrentSet()
    await set.load()
    expect(await set.choose('infrastructure-access')).toBe(false)
    expect(set.currentSlug.value).toBeNull()
  })

  it('clears', async () => {
    mockedPrefs.mockResolvedValue({ currentSet: 'infrastructure-access' })
    mockedRows.mockResolvedValue([row()])
    const set = useCurrentSet()
    await set.load()
    expect(await set.clear()).toBe(true)
    expect(set.current.value).toBeNull()
  })
})

describe('addDatasets', () => {
  beforeEach(() => {
    mockedPrefs.mockResolvedValue({ currentSet: 'infrastructure-access' })
    mockedRows.mockResolvedValue([row({ datasets: ['drinking-water'], layers: [] })])
  })

  it('MERGES rather than replaces, and keeps the order the set had', async () => {
    mockedUpdate.mockResolvedValue(row({ datasets: ['drinking-water', 'lead-pipes'] }))
    const set = useCurrentSet()
    await set.load()
    const result = await set.addDatasets(['lead-pipes'], ['Lead pipes'])
    expect(mockedUpdate).toHaveBeenCalledWith('infrastructure-access', {
      datasets: ['drinking-water', 'lead-pipes'],
    })
    expect(result.changed).toBe(true)
    expect(result.line).toBe('Added Lead pipes')
  })

  it('reports the layer the server ADOPTED (DP-A1)', async () => {
    mockedUpdate.mockResolvedValue({
      ...row({ datasets: ['drinking-water', 'lead-pipes'] }),
      adoptedLayers: ['internal-lead-pipes'],
    })
    const set = useCurrentSet()
    await set.load()
    const result = await set.addDatasets(['lead-pipes'], ['Lead pipes'])
    expect(result.line).toBe('Added Lead pipes · its layer is on the map')
    expect(result.adopted).toEqual(['internal-lead-pipes'])
  })

  it('sends NOTHING when it is already there, and says so', async () => {
    const set = useCurrentSet()
    await set.load()
    const result = await set.addDatasets(['drinking-water'], ['Drinking water'])
    expect(mockedUpdate).not.toHaveBeenCalled()
    expect(result.changed).toBe(false)
    expect(result.line).toBe('Already in Infrastructure access')
  })

  it('names the count rather than three titles when several go in at once', async () => {
    mockedUpdate.mockResolvedValue(row())
    const set = useCurrentSet()
    await set.load()
    const result = await set.addDatasets(['a', 'b', 'c'], ['A', 'B', 'C'])
    expect(result.line).toBe('Added 3 to Infrastructure access')
  })

  it('does nothing at all with no current set', async () => {
    mockedPrefs.mockResolvedValue({ currentSet: null })
    const set = useCurrentSet()
    await set.load()
    const result = await set.addDatasets(['lead-pipes'], ['Lead pipes'])
    expect(mockedUpdate).not.toHaveBeenCalled()
    expect(result).toEqual({ line: '', changed: false, adopted: [] })
  })

  it('replaces the local row with the server answer, so the counts cannot drift', async () => {
    mockedUpdate.mockResolvedValue(row({ datasets: ['drinking-water', 'lead-pipes'], layers: ['internal-lead-pipes'] }))
    const set = useCurrentSet()
    await set.load()
    await set.addDatasets(['lead-pipes'], ['Lead pipes'])
    expect(set.current.value?.datasets).toEqual(['drinking-water', 'lead-pipes'])
    expect(set.current.value?.layers).toEqual(['internal-lead-pipes'])
  })
})

describe('addLayers', () => {
  beforeEach(() => {
    mockedPrefs.mockResolvedValue({ currentSet: 'infrastructure-access' })
    mockedRows.mockResolvedValue([row({ datasets: [], layers: [] })])
    mockedUpdate.mockResolvedValue(row())
  })

  it('adds a `~measure` AND its parent dataset when the set lacks it', async () => {
    const set = useCurrentSet()
    await set.load()
    await set.addLayers(['internal-hospitals~count'], ['Hospitals per county'])
    expect(mockedUpdate).toHaveBeenCalledWith('infrastructure-access', {
      layers: ['internal-hospitals~count'],
      datasets: ['hospitals'],
    })
  })

  it('does not re-add a parent the set already holds', async () => {
    mockedRows.mockResolvedValue([row({ datasets: ['hospitals'], layers: [] })])
    const set = useCurrentSet()
    await set.load()
    await set.addLayers(['internal-hospitals~count'], ['Hospitals per county'])
    expect(mockedUpdate).toHaveBeenCalledWith('infrastructure-access', {
      layers: ['internal-hospitals~count'],
    })
  })

  it('a public registry layer belongs to no dataset, so only the layer goes in', async () => {
    const set = useCurrentSet()
    await set.load()
    await set.addLayers(['pct_Black'], ['Black population share'])
    expect(mockedUpdate).toHaveBeenCalledWith('infrastructure-access', { layers: ['pct_Black'] })
  })

  it('says "already in" when both the layer and its parent are there', async () => {
    mockedRows.mockResolvedValue([
      row({ datasets: ['hospitals'], layers: ['internal-hospitals~count'] }),
    ])
    const set = useCurrentSet()
    await set.load()
    const result = await set.addLayers(['internal-hospitals~count'], ['Hospitals per county'])
    expect(mockedUpdate).not.toHaveBeenCalled()
    expect(result.line).toBe('Already in Infrastructure access')
  })
})

describe('startFromThis', () => {
  it('makes a DRAFT, works in it, and hands back what the server made', async () => {
    mockedCreate.mockResolvedValue({ slug: 'memphis-dc', name: 'Memphis data centers', status: 'draft' })
    const set = useCurrentSet()
    await set.load()
    const made = await set.startFromThis({ name: 'Memphis data centres', layers: ['internal-sites'] })
    expect(mockedCreate).toHaveBeenCalledWith({
      name: 'Memphis data centres',
      layers: ['internal-sites'],
    })
    // The SERVER's name, not the typed one.
    expect(made.name).toBe('Memphis data centers')
    expect(set.currentSlug.value).toBe('memphis-dc')
    expect(mockedChoose).toHaveBeenCalledWith('memphis-dc')
  })

  it('a prefs route this build does not have does not fail the draft', async () => {
    mockedCreate.mockResolvedValue({ slug: 'memphis-dc', name: 'Memphis data centers' })
    mockedChoose.mockRejectedValue(new Error('no such route'))
    const set = useCurrentSet()
    await set.load()
    await expect(set.startFromThis({ name: 'Memphis' })).resolves.toMatchObject({ slug: 'memphis-dc' })
  })
})

describe('the picker, and what waits on it', () => {
  it('opens with an action, and choosing a set runs it', async () => {
    mockedRows.mockResolvedValue([row()])
    mockedUpdate.mockResolvedValue(row())
    const set = useCurrentSet()
    await set.load()
    const ran = vi.fn()
    set.openPicker(ran)
    expect(set.pickerOpen.value).toBe(true)
    await set.choose('infrastructure-access')
    expect(ran).toHaveBeenCalledTimes(1)
    expect(set.pickerOpen.value).toBe(false)
  })

  it('closing forgets what was waiting — a cancelled press must not fire later', async () => {
    mockedRows.mockResolvedValue([row()])
    const set = useCurrentSet()
    await set.load()
    const ran = vi.fn()
    set.openPicker(ran)
    set.closePicker()
    await set.choose('infrastructure-access')
    expect(ran).not.toHaveBeenCalled()
  })
})

describe('the arithmetic underneath', () => {
  it('reads a dataset out of a layer id — and only where there is one', () => {
    expect(datasetSlugForLayer('internal-drinking-water')).toBe('drinking-water')
    expect(datasetSlugForLayer('internal-hospitals~count')).toBe('hospitals')
    expect(datasetSlugForLayer('internal-water~pct_lead')).toBe('water')
    expect(datasetSlugForLayer('pct_Black')).toBeNull()
    expect(datasetSlugForLayer('combined_scores_v2')).toBeNull()
  })

  it('merges without reordering, and answers null for a change that is none', () => {
    expect(mergeMembers(['a', 'b'], ['c'])).toEqual(['a', 'b', 'c'])
    expect(mergeMembers(['a', 'b'], ['b'])).toBeNull()
    expect(mergeMembers(['a'], ['b', 'b'])).toEqual(['a', 'b'])
    expect(mergeMembers(['a'], ['  '])).toBeNull()
  })

  it('offers own drafts first, newest edit first', () => {
    const picked = pickableSets([
      row({ slug: 'old-draft', status: 'draft', updatedAt: '2026-12-01T00:00:00.000Z' }),
      row({ slug: 'team', status: 'published', updatedAt: '2026-12-11T00:00:00.000Z' }),
      row({ slug: 'new-draft', status: 'draft', updatedAt: '2026-12-10T00:00:00.000Z' }),
    ])
    expect(picked.map(r => r.slug)).toEqual(['new-draft', 'old-draft', 'team'])
  })

  it('a row with no status reads as published, so nothing acquires a draft pill', () => {
    const picked = pickableSets([
      row({ slug: 'no-status', status: undefined, updatedAt: '2026-12-11T00:00:00.000Z' }),
      row({ slug: 'draft', status: 'draft', updatedAt: '2026-12-01T00:00:00.000Z' }),
    ])
    expect(picked.map(r => r.slug)).toEqual(['draft', 'no-status'])
  })

  it('says what went in, and whether a layer came with it', () => {
    expect(addToSetLine({ added: ['Drinking water'], setName: 'Infra' })).toBe('Added Drinking water')
    expect(
      addToSetLine({ added: ['Drinking water'], setName: 'Infra', adopted: ['internal-drinking-water'] }),
    ).toBe('Added Drinking water · its layer is on the map')
    expect(addToSetLine({ added: ['A', 'B'], setName: 'Infra', adopted: ['x', 'y'] })).toBe(
      'Added A and B · their layers are on the map',
    )
    expect(addToSetLine({ added: [], already: ['A'], setName: 'Infra' })).toBe('Already in Infra')
    expect(addToSetLine({ added: [], setName: 'Infra' })).toBe('Nothing to add to Infra')
  })

  it('a server that reported no layers must not read as "it adopted none"', () => {
    // `adopted: null` is "the server said nothing" — the line claims only
    // what it knows, which is that the thing went in.
    expect(addToSetLine({ added: ['Drinking water'], setName: 'Infra', adopted: null })).toBe(
      'Added Drinking water',
    )
  })
})
