<template>
  <!-- Nothing for a reader with no session: a set is an internal object, and
       the public map must not grow so much as a wrapper for one. Nothing
       either when `requireSet` is on and no set is chosen — see that prop. -->
  <span
    v-if="internalUser && (!requireSet || !!current)"
    class="add-to-set"
    :class="`add-to-set--${density}`"
    :data-testid="testid"
  >
    <!-- The feedback line replaces the control, in the place the control
         was. A line somewhere else on the page is a line nobody reads. -->
    <span
      v-if="line"
      class="add-to-set-done"
      role="status"
      :data-testid="`${testid}-done`"
    >{{ line }}</span>

    <!-- Already there. Said rather than hidden, and not as a disabled Add:
         "In this set ✓" is an answer, and a greyed-out button is a puzzle. -->
    <span
      v-else-if="held"
      class="add-to-set-in"
      :data-testid="`${testid}-in`"
    >{{ inLabel }}</span>

    <!-- No current set: the control names the gap and opens the bar's own
         picker, carrying this add with it (`openPicker`'s pending action), so
         choosing a set then adds without a second press on this control.
         `requireSet` turns this off for a host that repeats the control
         thirty times down a list — see the prop. -->
    <button
      v-else-if="!current"
      type="button"
      class="blo-act"
      :class="{ 'blo-act--write': primary }"
      :data-testid="`${testid}-pick`"
      @click.stop.prevent="pickThenAdd"
    >Add to a set ▾</button>

    <button
      v-else
      type="button"
      class="blo-act"
      :class="{ 'blo-act--write': primary }"
      :data-testid="testid + '-add'"
      :aria-label="ariaLabel || undefined"
      :disabled="busy"
      @click.stop.prevent="add"
    >{{ busy ? 'Adding…' : addLabel }}</button>

    <span
      v-if="error"
      class="add-to-set-error"
      role="alert"
      :data-testid="`${testid}-error`"
    >{{ error }}</span>
  </span>
</template>

<script setup lang="ts">
/**
 * "Add to <set>", wherever a thing appears (DP-B5).
 *
 * ONE control, because the ticket puts it in six places — a finder card, the
 * entry page's header, the dataset page's header, the row drawer, every
 * layer row, and each stat row in the county rail — and six hand-written
 * copies is exactly the drift `LayerRow` was made to end: the first one to
 * gain the "its layer is on the map" clause would be the only one with it.
 *
 * ## What it adds
 *
 * Whatever it is given. `datasets` are catalog slugs; `layers` are map layer
 * ids, and a layer carries its DATASET in with it when the set lacks one —
 * `useCurrentSet.addLayers` does that, because a set drawing
 * `internal-hospitals~count` while holding nothing is a set whose member
 * list cannot explain its own map.
 *
 * ## Three states and a fourth
 *
 *  - **a current set, and this is not in it** — "Add to Infrastructure
 *    access" (or just "Add" where the row has no width for a name).
 *  - **a current set, and this is already in it** — "In this set ✓". Said,
 *    not hidden: a control that disappeared would read as a bug, and a
 *    disabled Add is a puzzle.
 *  - **no current set** — "Add to a set ▾", which opens the bar's picker and
 *    leaves this add waiting on it. One picker per surface (see
 *    `useCurrentSet.openPicker`), so there is one list of sets rather than
 *    six that can disagree.
 *  - **just added** — the one `role="status"` line, in the place the control
 *    was: "Added Drinking water · its layer is on the map".
 *
 * `.stop.prevent` on both presses: the finder's card IS a link, and a button
 * inside one would otherwise navigate instead of acting.
 */
import { computed, ref } from 'vue'
import { useAuth } from '@/composables/useAuth'
import { useCurrentSet } from '@/composables/useCurrentSet'

const props = withDefaults(
  defineProps<{
    /** Catalog slugs to add. */
    datasets?: string[]
    /** Their titles, for the feedback line — a reader who read a title must
     *  not be answered with a slug. */
    datasetNames?: string[]
    /** Map layer ids to add (a `~measure` brings its dataset with it). */
    layers?: string[]
    layerNames?: string[]
    /**
     * What the Add reads when there IS a current set.
     *
     * Default: "Add to <set name>", which is the version that says where the
     * thing is going. A caller with no room for a name passes `'Add'` — a
     * layer row in a 288px pane — and the set is named by the bar above it.
     */
    label?: string
    /** What "already in" reads. "In this set ✓" on a page header, "In set ✓"
     *  on a row. */
    inLabel?: string
    /**
     * The accessible name, when the visible label is shorter than the
     * sentence.
     *
     * The county rail's stat rows are the case: the row already prints the
     * measure's name beside the value, so the button reads "Add to set" — but
     * a screen reader moving button to button down the rail would hear "Add
     * to set" eight times, which names nothing. The full sentence goes here.
     */
    ariaLabel?: string
    /**
     * Draw nothing at all when there is no current set.
     *
     * For a host that repeats this control down a list — thirty layer rows in
     * the Lens — where thirty "Add to a set ▾" buttons would be thirty ways
     * to open the same picker and a column of noise over the real question.
     * The bar above the list is where a reader with no set chooses one; once
     * they have, every row grows its Add.
     */
    requireSet?: boolean
    density?: 'full' | 'compact'
    /**
     * Draw it filled. Off by default: this control is mostly repeated — a
     * button per card, per layer row, per stat — and a repeated row button is
     * never filled. The one caller that sets it is the bar that adds
     * everything a reader has picked.
     */
    primary?: boolean
    testid?: string
  }>(),
  {
    requireSet: false,
    datasets: () => [],
    datasetNames: () => [],
    layers: () => [],
    layerNames: () => [],
    label: '',
    inLabel: 'In this set ✓',
    ariaLabel: '',
    density: 'full',
    primary: false,
    testid: 'add-to-set',
  },
)

const emit = defineEmits<{
  /** The set changed. A host may refetch the chips that say which sets this
   *  dataset is in. */
  (e: 'added', adopted: string[]): void
}>()

const { internalUser } = useAuth()
const { current, openPicker, addDatasets, addLayers, holdsDataset, holdsLayer, addError } =
  useCurrentSet()

const busy = ref(false)
const line = ref('')
const error = ref('')

/** Is every one of the things this control offers already in the set? Not
 *  "any": a control over a measure and its parent dataset has done its job
 *  only when both are there. */
const held = computed(() => {
  if (!current.value) return false
  const all = [...props.datasets.map(holdsDataset), ...props.layers.map(holdsLayer)]
  return all.length > 0 && all.every(Boolean)
})

const addLabel = computed(() => props.label || `Add to ${current.value?.name ?? 'set'}`)

async function add(): Promise<void> {
  if (busy.value) return
  error.value = ''
  busy.value = true
  try {
    const results = []
    if (props.datasets.length) results.push(await addDatasets(props.datasets, props.datasetNames))
    if (props.layers.length) results.push(await addLayers(props.layers, props.layerNames))
    const said = results.filter(r => r.line)
    line.value = said.map(r => r.line).join(' · ')
    const adopted = results.flatMap(r => r.adopted)
    if (results.some(r => r.changed)) emit('added', adopted)
  } catch (err) {
    error.value = addError(err)
  } finally {
    busy.value = false
  }
}

/** Open the surface's picker, with this add waiting on the choice. */
function pickThenAdd(): void {
  error.value = ''
  openPicker(add)
}
</script>

<style scoped>
.add-to-set {
  display: inline-flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 0.35rem;
  min-width: 0;
}

.add-to-set--compact {
  font-size: var(--blo-text-eyebrow);
}

/* The two non-button states read as text, because neither is a thing to
   press — one is an answer and the other is a report. */
.add-to-set-in,
.add-to-set-done {
  font-size: var(--blo-text-meta);
  color: var(--blo-stone, #6b6560);
  overflow-wrap: anywhere;
}

.add-to-set--compact .add-to-set-in,
.add-to-set--compact .add-to-set-done {
  font-size: var(--blo-text-eyebrow);
}

.add-to-set-error {
  font-size: var(--blo-text-meta);
  color: var(--blo-orange-deep, #e65100);
}
</style>
