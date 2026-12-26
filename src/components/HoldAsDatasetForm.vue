<template>
  <div class="hold" data-testid="hold-form">
    <!-- Done. The two places to go from a dataset that now exists: its entry
         (on the Data tab, because the table is the thing just written) and
         the map it draws on. The form is gone — pressing Hold twice would
         make two datasets, and the second would 409 on the name. -->
    <p v-if="held" class="hold-done blo-type-meta" data-testid="hold-done">
      Saved as <strong>{{ held.title }}</strong> — {{ held.rows.toLocaleString() }}
      {{ held.rows === 1 ? 'row' : 'rows' }}, {{ held.columns.toLocaleString() }}
      {{ held.columns === 1 ? 'column' : 'columns' }}, filed under {{ topicLabel(held.category) }}.
      <RouterLink :to="entryUrl(held.dataset, 'data')" data-testid="hold-open">Open it</RouterLink>
      ·
      <RouterLink :to="mapHref(held)" data-testid="hold-show-on-map">Show on map</RouterLink>
    </p>

    <form v-else class="hold-body" data-testid="hold-fields" @submit.prevent="submit">
      <label class="hold-label" :for="`hold-name-${setSlug}`">Name this dataset</label>
      <input
        :id="`hold-name-${setSlug}`"
        v-model="name"
        type="text"
        maxlength="200"
        class="hold-input"
        data-testid="hold-name"
      />

      <label class="hold-label" :for="`hold-answers-${setSlug}`">What it answers</label>
      <input
        :id="`hold-answers-${setSlug}`"
        v-model="whatItAnswers"
        type="text"
        maxlength="500"
        class="hold-input"
        data-testid="hold-answers"
      />

      <fieldset class="hold-cols">
        <legend class="hold-label">Columns, and which one the map draws</legend>
        <!-- The index first: it is the column somebody built, and the one
             they are most likely to want drawn. A column is a checkbox and a
             radio on one row, because "is it in the file" and "is it the one
             drawn" are two questions about the same column. -->
        <label v-for="column in ordered" :key="column.id" class="hold-col" :data-testid="`hold-col-${column.id}`">
          <input
            type="checkbox"
            :checked="picked.includes(column.id)"
            :data-testid="`hold-pick-${column.id}`"
            @change="toggle(column.id)"
          />
          <span class="hold-col-name">{{ column.name }}</span>
          <span v-if="column.isIndex" class="hold-col-tag blo-type-meta">index</span>
          <span class="hold-col-draws">
            <input
              type="radio"
              :name="`hold-primary-${setSlug}`"
              :checked="primary === column.id"
              :disabled="!picked.includes(column.id)"
              :aria-label="`Draw ${column.name} on the map`"
              :data-testid="`hold-primary-${column.id}`"
              @change="primary = column.id"
            />
            <span class="blo-type-meta">draws</span>
          </span>
        </label>
      </fieldset>

      <!-- What the press will do, in one sentence. The row and column counts
           follow the checkboxes, so a reader who drops a column sees the file
           they are now asking for. -->
      <p class="hold-summary blo-type-meta" data-testid="hold-summary">{{ summary }}</p>

      <span class="hold-acts">
        <button
          type="submit"
          class="blo-act blo-act--write"
          :disabled="!canHold || saving"
          data-testid="hold-submit"
        >{{ saving ? 'Saving…' : 'Save as a dataset for the team' }}</button>
        <button type="button" class="blo-act" :disabled="saving" data-testid="hold-cancel" @click="emit('cancel')">
          Cancel
        </button>
      </span>

      <span v-if="!canHold" class="blo-type-unavailable hold-why" data-testid="hold-why">{{ why }}</span>
      <p v-if="error" role="alert" class="hold-error blo-type-meta" data-testid="hold-error">{{ error }}</p>
    </form>
  </div>
</template>

<script setup lang="ts">
/**
 * Save the county table as a dataset for the team (DP-D1; "hold" in the code).
 *
 * The review's Move 3: *"the table, or just the index column, is written as a
 * held dataset with lineage that names the set, the terms and the weights."*
 * This is the form in front of that — and the whole of its job is that a
 * reader knows what is about to be written to the team's library before they
 * press.
 *
 * Four fields and one sentence:
 *
 *  - **a name**, prefilled with the set's, because the table IS the set's
 *    answer and that is the name it will be cited under. The slug comes off
 *    it, so a name already taken is a 409 the reader fixes here.
 *  - **what it answers**, required — the one line every dataset in the
 *    library owes a reader (DP-C7), and the reason the server refuses without
 *    it rather than writing an entry nobody can tell apart from the others.
 *  - **which columns**, all on. A reader holding just the index gets a
 *    one-column dataset, which is the "or just the index column" half.
 *  - **which column the map draws**, among the chosen — the `layer` block's
 *    primary. An index is offered first and drawn by default.
 *
 * The summary sentence is computed, not written: it names the row count, the
 * column count and the FILING, so the Write says where the thing will end up
 * and not merely that something will happen. It is a prediction of the
 * filing (`dominantTopic`, mirrored from the server); the success line
 * reports the filing that actually happened.
 */
import { computed, ref } from 'vue'
import { RouterLink } from 'vue-router'
import { entryUrl } from '@/lib/libraryCatalog'
import { mapUrlForLayers } from '@/lib/mapDeepLinks'
import { friendlyError } from '@/lib/errors'
import { topicLabel } from '@/config/taxonomy'
import {
  dominantTopic,
  holdSetAsDataset,
  holdSummaryLine,
  setWorkspaceHref,
  type HeldDataset,
} from '@/lib/workingSets'

/** One column of the table, as the form offers it. */
export interface HoldColumnChoice {
  id: string
  name: string
  kind: 'layer' | 'derived'
  /** A 0-100 score this set computed — offered first, and drawn by default. */
  isIndex: boolean
  /** What the column is about (DP-C1), for the filing prediction. A derived
   *  column answers to no dataset's subject and carries none. */
  topic?: string | null
}

const props = defineProps<{
  setSlug: string
  setName: string
  /** The table's columns, in the table's own order. */
  columns: HoldColumnChoice[]
  /** How many counties the chosen columns cover between them — the table's
   *  own count, so the sentence cannot disagree with the rows above it. */
  countRows: (columnIds: string[]) => number
}>()

const emit = defineEmits<{
  /** It was written. The host re-reads the layer manifest, so the new dataset
   *  draws without a reload. */
  held: [HeldDataset]
  cancel: []
}>()

/** The index first, then the table's own order. */
const ordered = computed<HoldColumnChoice[]>(() => [
  ...props.columns.filter(c => c.isIndex),
  ...props.columns.filter(c => !c.isIndex),
])

const name = ref(props.setName)
const whatItAnswers = ref('')
const picked = ref<string[]>(props.columns.map(c => c.id))
const primary = ref(ordered.value[0]?.id ?? '')
const saving = ref(false)
const error = ref('')
const held = ref<HeldDataset | null>(null)

function toggle(id: string): void {
  picked.value = picked.value.includes(id) ? picked.value.filter(x => x !== id) : [...picked.value, id]
  // The drawn column has to be one of the columns in the file. Dropping it
  // moves the draw to the first one still chosen rather than leaving a radio
  // pointing at a column that is no longer going in.
  if (!picked.value.includes(primary.value)) {
    primary.value = ordered.value.find(c => picked.value.includes(c.id))?.id ?? ''
  }
}

/** The columns being held, in the order the form shows them. */
const chosen = computed(() => ordered.value.filter(c => picked.value.includes(c.id)))

const canHold = computed(
  () => !!name.value.trim() && !!whatItAnswers.value.trim() && chosen.value.length > 0 && !!primary.value,
)

/** Why the press is unavailable — the one line that is missing, named. */
const why = computed(() => {
  if (!name.value.trim()) return 'Name it before saving it.'
  if (!whatItAnswers.value.trim()) return 'Say what it answers before saving it: every dataset in the library does.'
  if (!chosen.value.length) return 'Choose at least one column.'
  return 'Choose which column the map draws.'
})

const summary = computed(() =>
  holdSummaryLine({
    rows: props.countRows(chosen.value.map(c => c.id)),
    columns: chosen.value.length,
    // The server files on the LAYER columns' topics: a derived column answers
    // to no dataset's subject, so an index alone is a composite.
    topicLabel: topicLabel(dominantTopic(chosen.value.filter(c => c.kind === 'layer').map(c => c.topic))),
  }),
)

/** The new layer, on the map, with the way back to the set that made it
 *  (MW-3's `from`/`fromTitle`, as every other map link carries). */
function mapHref(dataset: HeldDataset): string {
  return mapUrlForLayers([dataset.layerId], null, null, {
    path: setWorkspaceHref(props.setSlug),
    title: props.setName,
  })
}

async function submit(): Promise<void> {
  if (!canHold.value || saving.value) return
  saving.value = true
  error.value = ''
  try {
    const result = await holdSetAsDataset(props.setSlug, {
      name: name.value.trim(),
      whatItAnswers: whatItAnswers.value.trim(),
      // 'all' when nothing was unchecked, so the common press sends the
      // server the words "the whole table" rather than a list it then has to
      // compare against one.
      columns: chosen.value.length === props.columns.length ? 'all' : chosen.value.map(c => c.id),
      primary: primary.value,
    })
    held.value = result
    emit('held', result)
  } catch (err) {
    error.value = friendlyError(err, 'That table could not be saved as a dataset.')
  } finally {
    saving.value = false
  }
}
</script>

<style scoped>
.hold {
  margin: 8px 0 4px;
}

.hold-body {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-width: 48rem;
  padding: 10px 12px;
  border: 1px solid var(--blo-cream-divider, #e0d9ca);
  border-radius: 8px;
  background: var(--blo-cream-raised, #fbf8f1);
}

.hold-label {
  font-size: var(--blo-text-meta);
  color: var(--blo-stone);
}

.hold-input {
  font: inherit;
  font-size: 13px;
  padding: 4px 8px;
  border: 1px solid var(--blo-cream-divider, #e0d9ca);
  border-radius: 6px;
}

.hold-cols {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 4px 0 0;
  padding: 0;
  border: 0;
}

.hold-col {
  display: flex;
  align-items: baseline;
  gap: 6px;
  font-size: var(--blo-text-body);
}

.hold-col-name {
  color: var(--blo-ink);
}

.hold-col-tag {
  color: var(--blo-stone-soft);
}

/* The draw radio sits at the end of the row, away from the checkbox: two
   questions about one column, not one control with two states. */
.hold-col-draws {
  display: inline-flex;
  align-items: baseline;
  gap: 4px;
  margin-left: auto;
  color: var(--blo-stone);
}

.hold-summary {
  margin: 4px 0 0;
  color: var(--blo-ink);
}

.hold-acts {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 4px;
}

.hold-why {
  color: var(--blo-stone);
}

.hold-error {
  margin: 0;
  color: var(--blo-orange-deep, #e65100);
}

.hold-done {
  margin: 0;
  color: var(--blo-ink);
}
</style>
