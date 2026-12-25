/**
 * The set you are working in (DP-B5).
 *
 * ## Why a preference and not URL state
 *
 * "Which set does Add to set add to?" has to survive the hop from the finder
 * to a dataset page to the map and back, and it is **not a property of the
 * page** — two people opening the same link are not working in the same set,
 * and a reader who copies a dataset's URL to a colleague is sharing the
 * dataset, not their own working context. So it is stored per profile
 * (`GET/PUT /api/profile/prefs`) and read once per session, rather than
 * threaded through every query string in the app.
 *
 * ## One module-level state, loaded once
 *
 * A singleton, the way `useAuth` is: the bar in the pane, the bar on the
 * finder and the Add control on a layer row are three components that must
 * never disagree about which set is current, and a per-component copy would
 * mean three reads of the same two routes on every navigation.
 *
 * Nothing here fetches at import time. `load()` is idempotent and the bar
 * calls it on mount; a component that only READS `current` (every Add
 * control) costs nothing. That matters because `LayerRow` ships in the
 * public map's bundle, where there is no session to ask about.
 *
 * ## What an add actually does
 *
 * `addDatasets` and `addLayers` both go through `PUT /api/working-sets/:slug`
 * with the MERGED list, because that route is the one place adoption happens
 * (DP-A1): adding a dataset that draws makes the set take on its
 * `internal-<slug>` layer, and the response says which layers moved. That is
 * what lets the feedback line say *"its layer is on the map"* rather than
 * leaving a reader to notice. A merge that changes nothing sends no PUT and
 * reports "already in" — a press that does nothing must not look like a save.
 */

import { computed, ref } from 'vue'
import { useAuth, registerLogoutHook } from '@/composables/useAuth'
import { friendlyError } from '@/lib/errors'
import {
  addToSetLine,
  clearCurrentSet,
  createWorkingSet,
  datasetSlugForLayer,
  fetchProfilePrefs,
  fetchWorkingSetRows,
  mergeMembers,
  pickableSets,
  reportedLayers,
  setCurrentSet,
  updateWorkingSet,
  type CreatedWorkingSet,
  type SetFraming,
  type WorkingSetRow,
} from '@/lib/workingSets'

/** Every set this reader may work in — published, plus their own drafts. */
const sets = ref<WorkingSetRow[]>([])
/** The slug of the current set, as the profile has it. */
const currentSlug = ref<string | null>(null)
/** Has the pair of reads settled? Three states have to be told apart: not
 *  asked yet, asked and there is no set, asked and here it is. */
const ready = ref(false)
/** The one in-flight load, so eight components mounting at once make one
 *  pair of requests. */
let loading: Promise<void> | null = null

/**
 * Is the bar's picker open, and what is waiting on it?
 *
 * ONE picker per surface, in the current-set bar — and the bar is on every
 * surface that has an Add control. So an Add with no current set reads "Add
 * to a set ▾", asks for the picker, and leaves the thing it was going to do
 * here; choosing a set runs it. The alternative was a picker inside each of
 * the six Add controls, which is six lists that can disagree about which
 * sets exist and six places to fix when the list grows a facet.
 */
const pickerOpen = ref(false)
const pending = ref<(() => void | Promise<void>) | null>(null)

/** A logout must not leave the next reader looking at somebody else's set. */
registerLogoutHook(() => {
  sets.value = []
  currentSlug.value = null
  ready.value = false
  pickerOpen.value = false
  pending.value = null
  loading = null
})

/** What an Add reports back, as the control's own `role="status"` line. */
export interface AddResult {
  /** The sentence to show where the control was. '' when nothing happened. */
  line: string
  /** Did the set actually change? */
  changed: boolean
  /** DP-A1's adopted layer ids, when the server reported any. */
  adopted: string[]
}

const NOTHING: AddResult = { line: '', changed: false, adopted: [] }

export function useCurrentSet() {
  const { internalUser, internalAuthReady } = useAuth()

  /** The current set's row, or null. Null also covers "the pref names a set
   *  this reader can no longer see" — an archived set, or one whose draft was
   *  deleted — because the row is what the bar draws and there is none. */
  const current = computed<WorkingSetRow | null>(
    () => sets.value.find(row => row.slug === currentSlug.value) ?? null,
  )

  /** The picker's options, own drafts first. */
  const options = computed(() => pickableSets(sets.value))

  /**
   * Read the prefs and the set list, once per session.
   *
   * Both reads are tolerant: a logged-out reader 401s and ends with an empty
   * list and no current set, which is exactly the state the bar renders
   * nothing from. A failed read of a preference must never be a failed page.
   */
  async function load(): Promise<void> {
    // On a cold load the bar mounts before `/api/me` has answered, and "nobody
    // is logged in" is not known until it has. Taking it as known left a
    // signed-in reader with a saved set on "Not working in a set".
    if (!internalUser.value) await internalAuthReady
    if (loading) return loading
    if (!internalUser.value) {
      ready.value = true
      return
    }
    loading = (async () => {
      const [prefs, rows] = await Promise.all([
        fetchProfilePrefs(),
        fetchWorkingSetRows().catch(() => [] as WorkingSetRow[]),
      ])
      sets.value = rows
      currentSlug.value = prefs.currentSet
      ready.value = true
    })().finally(() => {
      loading = null
    })
    return loading
  }

  /** Re-read the set list without losing the choice — after a draft is made
   *  elsewhere, or after an add changed a set's counts. */
  async function refresh(): Promise<void> {
    if (!internalUser.value) return
    sets.value = await fetchWorkingSetRows().catch(() => sets.value)
  }

  /** Work in this set. Returns false when the preference could not be saved
   *  at all, so a caller can say one quiet line rather than nothing. */
  async function choose(slug: string): Promise<boolean> {
    const outcome = await setCurrentSet(slug)
    if (outcome !== 'saved') return false
    currentSlug.value = slug
    // A set chosen from a link, or one made in another tab, may not be in the
    // list this session read at login.
    if (!sets.value.some(row => row.slug === slug)) await refresh()
    await runPending()
    return true
  }

  /**
   * Ask the surface's bar to open its picker, and leave behind what to do
   * once a set has been chosen.
   *
   * `run` is optional: "Change" on the bar opens the picker to change the
   * set and nothing more, while "Add to a set ▾" opens it in order to then
   * add. Either way the picker is the bar's, so there is one list.
   */
  function openPicker(run?: () => void | Promise<void>): void {
    pending.value = run ?? null
    pickerOpen.value = true
  }

  function closePicker(): void {
    pickerOpen.value = false
    pending.value = null
  }

  /** Run and forget whatever was waiting on a choice. Forgotten FIRST, so a
   *  failure inside it cannot leave the action armed for the next choice. */
  async function runPending(): Promise<void> {
    const run = pending.value
    pending.value = null
    pickerOpen.value = false
    if (run) await run()
  }

  /** Stop working in a set. */
  async function clear(): Promise<boolean> {
    const outcome = await clearCurrentSet()
    if (outcome !== 'saved') return false
    currentSlug.value = null
    return true
  }

  /**
   * The one writer (DP-A1).
   *
   * Sends the merged lists and reads back what the server adopted. The local
   * row is replaced with the server's answer rather than patched, so the
   * bar's counts are the server's counts and cannot drift from them.
   */
  async function put(
    slug: string,
    fields: { datasets?: string[]; layers?: string[] },
  ): Promise<{ adopted: string[] }> {
    const updated = await updateWorkingSet(slug, fields)
    const at = sets.value.findIndex(row => row.slug === slug)
    if (at >= 0) sets.value = sets.value.map((row, i) => (i === at ? { ...row, ...updated } : row))
    return { adopted: reportedLayers(updated, 'adoptedLayers') ?? [] }
  }

  /**
   * Add datasets to the current set.
   *
   * `names` is what the reader called the things — the finder's card titles,
   * a dataset page's own h1 — because a feedback line that said
   * `drinking-water-2023` would be naming a slug at somebody who read a
   * title. Falls back to the slug when a caller has no title to hand.
   */
  async function addDatasets(slugs: readonly string[], names: readonly string[] = []): Promise<AddResult> {
    const set = current.value
    if (!set || slugs.length === 0) return NOTHING
    const nameOf = (slug: string, i: number) => names[i] || slug
    const added: string[] = []
    const already: string[] = []
    slugs.forEach((slug, i) => (set.datasets.includes(slug) ? already : added).push(nameOf(slug, i)))
    const merged = mergeMembers(set.datasets, slugs)
    if (!merged) {
      return { line: addToSetLine({ added: [], already, setName: set.name }), changed: false, adopted: [] }
    }
    const { adopted } = await put(set.slug, { datasets: merged })
    return {
      line: addToSetLine({ added, already, setName: set.name, adopted }),
      changed: true,
      adopted,
    }
  }

  /**
   * Add layers to the current set — and the dataset each one belongs to, when
   * the set does not hold it yet.
   *
   * That second half is the whole of why this is not `addDatasets`' twin: a
   * `~measure` id is a READING of a dataset, not a dataset, so a set that
   * drew `internal-hospitals~count` while holding nothing would be a set
   * whose member list could not explain its own map. `datasetSlugForLayer`
   * is the one place that id grammar is read.
   */
  async function addLayers(ids: readonly string[], names: readonly string[] = []): Promise<AddResult> {
    const set = current.value
    if (!set || ids.length === 0) return NOTHING
    const nameOf = (id: string, i: number) => names[i] || id
    const added: string[] = []
    const already: string[] = []
    ids.forEach((id, i) => (set.layers.includes(id) ? already : added).push(nameOf(id, i)))
    const parents = ids
      .map(datasetSlugForLayer)
      .filter((slug): slug is string => !!slug && !set.datasets.includes(slug))
    const layers = mergeMembers(set.layers, ids)
    const datasets = parents.length ? mergeMembers(set.datasets, parents) : null
    if (!layers && !datasets) {
      return { line: addToSetLine({ added: [], already, setName: set.name }), changed: false, adopted: [] }
    }
    const { adopted } = await put(set.slug, {
      ...(layers ? { layers } : {}),
      ...(datasets ? { datasets } : {}),
    })
    return {
      line: addToSetLine({ added, already, setName: set.name, adopted }),
      changed: true,
      adopted,
    }
  }

  /**
   * Start a set from what is on this page, and work in it.
   *
   * A DRAFT, because everything made in the browser is one (DP-B1) — the
   * reader has not published anything by pressing "Start a set from this
   * page", and private by default is the whole of phase B.
   *
   * Returns what the SERVER made, name included: a caller that showed the
   * name it typed rather than the name that was stored would be showing a
   * different set's name the first time the server normalises one.
   *
   * **The preference and the list refresh do not block it, and cannot fail
   * it.** The draft exists the moment the POST comes back; a preference
   * route this build does not have, or a slow list, must not turn a save
   * that worked into an error over a map somebody has been building.
   */
  async function startFromThis(input: {
    name: string
    datasets?: string[]
    layers?: string[]
    framing?: SetFraming | null
    purpose?: string
  }): Promise<CreatedWorkingSet> {
    const made = await createWorkingSet({
      name: input.name,
      ...(input.purpose ? { purpose: input.purpose } : {}),
      ...(input.datasets?.length ? { datasets: [...input.datasets] } : {}),
      ...(input.layers?.length ? { layers: [...input.layers] } : {}),
      ...(input.framing ? { framing: input.framing } : {}),
    })
    // Current at once, locally: the bar has to say "Working in <name>" on the
    // same tick the form closes, and the row it reads arrives with the
    // refresh below.
    currentSlug.value = made.slug
    void setCurrentSet(made.slug).catch(() => 'unavailable' as const)
    void refresh()
    void runPending()
    return made
  }

  /** Does the current set already hold this dataset? What "In this set ✓"
   *  reads off. */
  function holdsDataset(slug: string): boolean {
    return !!current.value?.datasets.includes(slug)
  }

  /** …and this layer. */
  function holdsLayer(id: string): boolean {
    return !!current.value?.layers.includes(id)
  }

  return {
    sets,
    options,
    current,
    currentSlug,
    ready,
    pickerOpen,
    openPicker,
    closePicker,
    load,
    refresh,
    choose,
    clear,
    addDatasets,
    addLayers,
    startFromThis,
    holdsDataset,
    holdsLayer,
    /** One sentence for a failed add, in the vocabulary the rest of the app
     *  uses — exported so each of the six call sites does not write its own. */
    addError: (err: unknown) => friendlyError(err, 'That could not be added to the set.'),
  }
}

/** Test seam: forget the session's loaded state. Nothing in the app calls
 *  this — a logout goes through `registerLogoutHook` above. */
export function resetCurrentSetForTests(): void {
  sets.value = []
  currentSlug.value = null
  ready.value = false
  pickerOpen.value = false
  pending.value = null
  loading = null
}
