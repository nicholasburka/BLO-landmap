<template>
  <div class="save-as-set">
    <p v-if="made" class="save-as-set-done blo-type-meta" data-testid="save-as-set-done">
      Saved as a private set · working in it now ·
      <RouterLink :to="setWorkspaceHref(made.slug)">Open {{ made.name }}</RouterLink>
    </p>

    <form v-else-if="formOpen" class="save-as-set-form" data-testid="save-as-set-form" @submit.prevent="save">
      <label class="save-as-set-label" for="save-as-set-name-input">Name this set</label>
      <input
        id="save-as-set-name-input"
        v-model="name"
        type="text"
        maxlength="120"
        class="save-as-set-input"
        data-testid="save-as-set-name"
      />
      <span class="save-as-set-actions">
        <button
          type="submit"
          class="blo-act blo-act--write"
          data-testid="save-as-set-save"
          :disabled="!canSave"
        >{{ saving ? 'Saving…' : 'Save' }}</button>
        <button
          type="button"
          class="blo-act"
          data-testid="save-as-set-cancel"
          :disabled="saving"
          @click="cancel"
        >Cancel</button>
      </span>
      <p v-if="error" role="alert" class="save-as-set-error blo-type-meta" data-testid="save-as-set-error">
        {{ error }}
      </p>
    </form>

    <button
      v-else
      type="button"
      class="blo-act"
      :class="{ 'blo-act--write': primary }"
      data-testid="save-as-set"
      :disabled="!hasDrawn"
      @click="reveal"
    >Save as a private set</button>
  </div>
</template>

<script setup lang="ts">
/**
 * "Save as a private set", from inside a map pane (MW-5).
 *
 * The one implementation: `PaneLens` mounts this at the bottom of the pane's
 * overlay, and `ExploreMapPane` — which had its own copy of this form before
 * this ticket — is now a thin host of it too (see that component's own
 * docblock for which of its old testids moved here).
 *
 * **Never navigates.** Saving replaces the form with a link to the set's own
 * workspace; the reader stays on the host page with the pane still open,
 * which is the whole point of a pane over a hard navigation to `/`.
 *
 * What gets saved is everything DRAWN — the scored county layers (with their
 * live weights and directions), the point/line/state overlays, and the
 * contamination site layers that are on — plus the map's own viewport and
 * the record (if any) the view was opened on. `framing.layers` can be empty:
 * MW-4's bare start means a pane can be legitimately showing only points
 * with nothing scored, and the server's framing validator was relaxed
 * (`parseFraming`, MW-5) specifically so that round-trips instead of 400ing.
 *
 * DP-B4/DP-B5 change three things and no more:
 *
 *  - **It says DRAFT**, because that is what `POST /api/working-sets` has
 *    made since DP-B1. The words were the only part still describing the
 *    old behaviour, and "Save as working set" over a control that makes a
 *    private draft is the kind of lie a reader only finds out about when
 *    they go looking for it in the team's library.
 *  - **The reader is working in it afterwards.** Through
 *    `useCurrentSet.startFromThis`, so the one creation path in the app also
 *    sets the preference — a reader who just named a set is in it, and
 *    making them then choose it from a picker is asking a question they have
 *    already answered.
 *  - **It reads the map through `framingOf`**, which is where the three
 *    callers of "this map, as a framing" now agree: this control, the
 *    scratch autosave, and the bar's "Start a set from this page". Four
 *    local computeds doing it by hand were the version that could drift.
 */
import { computed, ref } from 'vue'
import { RouterLink } from 'vue-router'
import type { MapLayerState, MapQueryState } from '@/composables/useMapState'
import { drawnLayerIdsOf, framingOf, layerNameOf } from '@/composables/useMapState'
import type { MapFocus } from '@/lib/mapDeepLinks'
import { setWorkspaceHref } from '@/lib/workingSets'
import { useCurrentSet } from '@/composables/useCurrentSet'
import { friendlyError } from '@/lib/errors'

const props = withDefaults(
  defineProps<{
    /** The same `MapLayerState` the canvas draws from. */
    layers: MapLayerState
    /** The same `MapQueryState`, for the live weights/directions and the
     *  filters, limit and region axis a saved set should remember too. */
    query: MapQueryState
    /** MW-2's record this view was opened on, if any — forwarded into the
     *  saved framing so the set remembers it. */
    focus?: MapFocus | null
    /** Keeping the combination is the main job here ("New set"), so this is the
     *  filled control. Beside somebody else's page it is not. */
    primary?: boolean
  }>(),
  { focus: null, primary: false },
)

const emit = defineEmits<{
  /** DP-B4: a draft was made from this map, so a host keeping a scratch of
   *  it can forget the scratch — the work has become something. */
  (e: 'draft-made', slug: string): void
}>()

const { startFromThis } = useCurrentSet()

const formOpen = ref(false)
const name = ref('')
const saving = ref(false)
const error = ref('')
const made = ref<{ slug: string; name: string } | null>(null)

/**
 * Everything drawn, in the order a reader would read it off the map — from
 * `useMapState`'s own reader, which is where "what is on this map" is now
 * answered once.
 *
 * `drawnLayerIdsOf` reads the raw selections and deliberately NOT
 * `query.scoring.value`: that computed excludes the precomputed BLO index,
 * because the index is not part of a WEIGHTED FORMULA — it is drawn straight
 * from its own column. But it is still drawn, and "everything drawn" is the
 * whole point of this control.
 */
const drawnIds = computed(() => drawnLayerIdsOf(props.layers))
const hasDrawn = computed(() => drawnIds.value.length > 0)

/** The name field's prefill: what is drawn, named — "Data centers
 *  (FracTracker)" for one layer, several joined for more than one. */
const suggestedName = computed(() => drawnIds.value.map(id => layerNameOf(props.layers, id)).join(' · '))

const canSave = computed(() => !!name.value.trim() && !saving.value)

function reveal(): void {
  name.value = suggestedName.value
  error.value = ''
  formOpen.value = true
}

function cancel(): void {
  formOpen.value = false
  name.value = ''
  error.value = ''
}

async function save(): Promise<void> {
  const trimmed = name.value.trim()
  if (!trimmed || saving.value) return
  saving.value = true
  error.value = ''
  try {
    // DP-B5: the one creation path — it makes the draft, sets the preference
    // and refreshes the picker's list, so a reader who just named a set is
    // working in it rather than being asked to choose it.
    const draft = await startFromThis({
      name: trimmed,
      layers: [...drawnIds.value],
      framing: framingOf(props.layers, props.query, props.focus ?? null),
    })
    // The SERVER's name, not the typed one: a slug is derived from it and a
    // name can be normalised, and the link under this line has to open the
    // thing it names.
    made.value = { slug: draft.slug, name: draft.name }
    formOpen.value = false
    emit('draft-made', draft.slug)
  } catch (err) {
    error.value = friendlyError(err, 'That set could not be saved.')
  } finally {
    saving.value = false
  }
}
</script>

<style scoped>
.save-as-set {
  margin-top: 4px;
}

.save-as-set-form {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.save-as-set-label {
  font-size: var(--blo-text-meta);
  color: var(--blo-stone);
}

.save-as-set-input {
  font: inherit;
  font-size: 13px;
  padding: 4px 8px;
  border: 1px solid var(--blo-cream-divider, #e0d9ca);
  border-radius: 6px;
}

.save-as-set-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.save-as-set-error {
  color: var(--blo-orange-deep, #e65100);
}

.save-as-set-done {
  color: var(--blo-ink);
}
</style>
