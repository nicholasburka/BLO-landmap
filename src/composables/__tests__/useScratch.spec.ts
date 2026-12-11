import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref, nextTick } from 'vue'
import { mount, flushPromises } from '@vue/test-utils'

/**
 * The map you were in the middle of (DP-B4).
 *
 * Three rules are what this file is judged on, because each of them is a way
 * the feature could be worse than nothing:
 *
 *  - **Nothing is auto-created.** A reader who opens a map and leaves writes
 *    no document.
 *  - **One write per gesture.** The viewport fires a run of events; the
 *    debounce has to turn that into one.
 *  - **An autosave never surfaces an error.** A failed write is silent.
 *
 * The URL-wins rule lives with the surface that owns a URL (`Map.vue`), and
 * is tested there; this composable deliberately HANDS BACK a framing rather
 * than applying one, which is the shape that makes the host's decision
 * possible at all.
 */

vi.mock('@/lib/workingSets', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/workingSets')>()),
  fetchScratch: vi.fn(),
  saveScratch: vi.fn(),
  clearScratch: vi.fn(),
}))

const userRef = ref<{ username: string; role: 'admin' | 'internal' } | null>({
  username: 'maria',
  role: 'internal',
})
vi.mock('@/composables/useAuth', () => ({
  useAuth: () => ({ internalUser: userRef }),
  registerLogoutHook: vi.fn(),
}))

import { clearScratch, fetchScratch, saveScratch, type SetFraming } from '@/lib/workingSets'
import { useMapState, type MapState } from '@/composables/useMapState'
import { useScratch, SCRATCH_DEBOUNCE_MS } from '@/composables/useScratch'

const mockedSave = vi.mocked(saveScratch)
const mockedFetch = vi.mocked(fetchScratch)
const mockedClear = vi.mocked(clearScratch)

let state: MapState
let scratch: ReturnType<typeof useScratch>

/** A host, because `useScratch` registers a watcher and an unmount hook. */
function host(options: { enabled?: () => boolean } = {}) {
  return mount({
    setup() {
      scratch = useScratch({
        surface: 'map',
        layers: state.layers,
        query: state.query,
        ...options,
      })
      return () => null
    },
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers()
  userRef.value = { username: 'maria', role: 'internal' }
  mockedSave.mockResolvedValue(true)
  mockedFetch.mockResolvedValue(null)
  mockedClear.mockResolvedValue(true)
  state = useMapState()
})

afterEach(() => {
  vi.useRealTimers()
})

/** Let the debounce elapse and the write settle. */
async function settle(ms = SCRATCH_DEBOUNCE_MS): Promise<void> {
  await nextTick()
  vi.advanceTimersByTime(ms)
  await flushPromises()
}

describe('what triggers a write', () => {
  it('writes NOTHING for a map nobody has touched', async () => {
    host()
    await settle()
    expect(mockedSave).not.toHaveBeenCalled()
    expect(scratch.exists.value).toBe(false)
  })

  it('writes two seconds after a layer goes on', async () => {
    host()
    state.layers.toggle.demographic('pct_Black')
    await nextTick()
    // Not yet: the debounce is what keeps a drag from being twelve writes.
    vi.advanceTimersByTime(SCRATCH_DEBOUNCE_MS - 1)
    expect(mockedSave).not.toHaveBeenCalled()
    await settle(1)
    expect(mockedSave).toHaveBeenCalledTimes(1)
    expect(mockedSave.mock.calls[0][0]).toBe('map')
    const framing = mockedSave.mock.calls[0][1] as SetFraming
    expect(framing.layers.map(l => l.layerId)).toContain('pct_Black')
  })

  it('a run of changes is ONE write — a pinch-zoom is not twelve', async () => {
    host()
    for (let zoom = 4; zoom < 10; zoom++) {
      state.layers.viewport.value = { center: [-98.5, 39.5], zoom }
      await nextTick()
      vi.advanceTimersByTime(100)
    }
    await settle()
    expect(mockedSave).toHaveBeenCalledTimes(1)
    expect((mockedSave.mock.calls[0][1] as SetFraming).viewport?.zoom).toBe(9)
  })

  it('writes the weights and the frame, not just which layers are on', async () => {
    host()
    state.query.apply({
      layers: [{ layerId: 'pct_Black', weight: 8, direction: 'lower_better' }],
      filters: [{ layerId: 'pct_Black', operator: 'greater_than', value: 20 }],
      limit: 25,
      regionStates: ['TN'],
    })
    state.layers.viewport.value = { center: [-90.05, 35.15], zoom: 8 }
    await settle()
    const framing = mockedSave.mock.calls[0][1] as SetFraming
    expect(framing.layers).toEqual([{ layerId: 'pct_Black', weight: 8, direction: 'lower_better' }])
    expect(framing.filters).toHaveLength(1)
    expect(framing.limit).toBe(25)
    expect(framing.regionStates).toEqual(['TN'])
    expect(framing.viewport).toEqual({ center: [-90.05, 35.15], zoom: 8 })
  })
})

describe('who writes, and when they are not allowed to', () => {
  it('a logged-out reader writes nothing — a scratch is per profile', async () => {
    userRef.value = null
    host()
    state.layers.toggle.demographic('pct_Black')
    await settle()
    expect(mockedSave).not.toHaveBeenCalled()
  })

  it('a host that says "not yet" writes nothing — a restore must not be saved over', async () => {
    const allowed = ref(false)
    host({ enabled: () => allowed.value })
    state.layers.toggle.demographic('pct_Black')
    await settle()
    expect(mockedSave).not.toHaveBeenCalled()

    allowed.value = true
    state.layers.toggle.demographic('diversity_index')
    await settle()
    expect(mockedSave).toHaveBeenCalledTimes(1)
  })

  it('a failed write says nothing at all — a reader panning a map is not shown storage', async () => {
    mockedSave.mockResolvedValue(false)
    host()
    state.layers.toggle.demographic('pct_Black')
    await settle()
    expect(mockedSave).toHaveBeenCalledTimes(1)
    expect(scratch.exists.value).toBe(false)
    expect(scratch.savedAt.value).toBe('')
  })

  it('a pending write dies with the surface', async () => {
    const w = host()
    state.layers.toggle.demographic('pct_Black')
    await nextTick()
    w.unmount()
    vi.advanceTimersByTime(SCRATCH_DEBOUNCE_MS * 2)
    await flushPromises()
    expect(mockedSave).not.toHaveBeenCalled()
  })
})

describe('restore', () => {
  it('hands the stored framing BACK rather than applying it', async () => {
    const stored: SetFraming = {
      layers: [{ layerId: 'pct_Black', weight: 5 }],
      filters: [],
      limit: null,
      regionStates: [],
      viewport: { center: [-90.05, 35.15], zoom: 8 },
    }
    mockedFetch.mockResolvedValue({ surface: 'map', state: stored, updatedAt: '2026-12-10T09:00:00.000Z' })
    host()
    const framing = await scratch.restore()
    expect(framing).toEqual(stored)
    // Nothing was put on the map: the host decides, because only it knows
    // which ids need a loader.
    expect(state.layers.demographic.value).not.toContain('pct_Black')
    expect(scratch.exists.value).toBe(true)
    expect(scratch.savedAt.value).toBe('2026-12-10T09:00:00.000Z')
  })

  it('null for a surface nobody has worked on', async () => {
    host()
    expect(await scratch.restore()).toBeNull()
    expect(scratch.exists.value).toBe(false)
  })

  it('asks nothing when nobody is logged in', async () => {
    userRef.value = null
    host()
    expect(await scratch.restore()).toBeNull()
    expect(mockedFetch).not.toHaveBeenCalled()
  })
})

describe('clear', () => {
  it('forgets the document and cancels anything pending', async () => {
    host()
    state.layers.toggle.demographic('pct_Black')
    await settle()
    expect(scratch.exists.value).toBe(true)

    state.layers.toggle.demographic('diversity_index')
    await nextTick()
    await scratch.clear()
    vi.advanceTimersByTime(SCRATCH_DEBOUNCE_MS * 2)
    await flushPromises()
    expect(mockedClear).toHaveBeenCalledWith('map')
    expect(scratch.exists.value).toBe(false)
    // The second change's write was cancelled, so clearing is not immediately
    // undone by a debounce that was already in flight.
    expect(mockedSave).toHaveBeenCalledTimes(1)
  })
})

describe('what the bar counts', () => {
  it('counts what is DRAWN, off the live map and not off the stored document', async () => {
    host()
    // The public map opens with its own index on, which is why `Map.vue`
    // gates the bar's count on a scratch EXISTING rather than on this number
    // — otherwise a first-time visitor would be told they have a scratch.
    expect(scratch.drawn.value).toEqual(['combined_scores_v2'])
    state.layers.toggle.demographic('pct_Black')
    await nextTick()
    expect(scratch.drawn.value).toEqual(['pct_Black'])
  })
})
