<template>
  <section class="set-places" data-testid="set-places">
    <div class="p-head">
      <form v-if="naming" class="p-rename" @submit.prevent="saveName">
        <label class="p-rename-label">
          <span class="blo-type-meta">Name</span>
          <input
            ref="nameInput"
            v-model="draftName"
            type="text"
            class="p-input"
            :maxlength="SELECTION_NAME_MAX"
            data-testid="places-name-input"
            @keydown.esc.prevent="stopNaming"
          />
        </label>
        <button
          type="submit"
          class="blo-act blo-act--write"
          :disabled="!draftName.trim()"
          data-testid="places-name-save"
        >Save</button>
        <button type="button" class="blo-act" data-testid="places-name-cancel" @click="stopNaming">Cancel</button>
      </form>
      <template v-else>
        <h2 class="p-name" data-testid="places-name">{{ name }}</h2>
        <button
          v-if="canEdit"
          ref="renameButton"
          type="button"
          class="blo-act"
          :aria-label="`Rename ${name}`"
          data-testid="places-rename"
          @click="startNaming"
        >Rename</button>
      </template>
      <label v-if="places.length" class="p-only">
        <input
          type="checkbox"
          :checked="only"
          data-testid="places-only"
          @change="emit('update:only', ($event.target as HTMLInputElement).checked)"
        />
        Only these, on the Counties tab and the map
      </label>
    </div>

    <div v-if="!rows.length" class="state-note" data-testid="places-empty">
      <p>
        No counties here yet. This is the short list this set is about: the places you are weighing, or the ones you
        are going to write about, in order.
      </p>
      <template v-if="canEdit">
        <p>Add a county from the Counties tab, the map, or anywhere a county appears.</p>
        <!-- Those controls write to the set being worked in, which need not
             be this one. -->
        <p v-if="addsElsewhere" data-testid="places-adds-elsewhere">
          {{ placesSet ? `They are going to ${placesSet.name} at the moment` : 'They are going to your shortlist at the moment' }}
          — press “Work in this set” above to collect them here.
        </p>
      </template>
    </div>

    <template v-else>
      <!-- `role` said out loud: Safari drops list semantics from a list with
           no markers, and the order is the point of this one. -->
      <ol ref="list" class="p-list" role="list" :aria-label="name">
        <li v-for="(row, i) in rows" :key="row.geoId" class="p-row" data-testid="place-row">
          <span class="p-rank" data-testid="place-rank">{{ i + 1 }}</span>
          <span class="p-main">
            <span class="p-county">{{ row.name }}</span>
            <span v-if="index" class="p-value" data-testid="place-index">
              {{ index.label }}: {{ contextCell(index.values, row.geoId) }}
            </span>
          </span>
          <span class="p-acts">
            <button
              type="button"
              class="blo-act"
              :aria-label="`Show ${row.name} on map`"
              data-testid="place-show-on-map"
              @click="emit('show-on-map', row.geoId)"
            >Show on map</button>
            <button
              type="button"
              class="blo-act"
              :aria-label="`${openGeoId === row.geoId ? 'Close' : 'Open'} ${row.name}`"
              :aria-expanded="openGeoId === row.geoId"
              data-testid="place-open"
              @click="openGeoId = openGeoId === row.geoId ? '' : row.geoId"
            >{{ openGeoId === row.geoId ? 'Close' : 'Open' }}</button>
            <template v-if="canEdit">
              <template v-if="rows.length > 1">
                <button
                  type="button"
                  class="blo-act p-move"
                  :disabled="i === 0"
                  :aria-label="`Move ${row.name} up`"
                  data-testid="place-up"
                  @click="move(i, -1)"
                >↑</button>
                <button
                  type="button"
                  class="blo-act p-move"
                  :disabled="i === rows.length - 1"
                  :aria-label="`Move ${row.name} down`"
                  data-testid="place-down"
                  @click="move(i, 1)"
                >↓</button>
              </template>
              <template v-if="removing === row.geoId">
                <span class="blo-type-unavailable p-ask" data-testid="place-remove-ask">
                  Remove {{ row.name }} from {{ name }}?
                </span>
                <button
                  type="button"
                  class="blo-act blo-act--write"
                  :aria-label="`Remove ${row.name}`"
                  data-testid="place-remove-confirm"
                  @click="removeOne(row)"
                >Remove it</button>
                <button
                  type="button"
                  class="blo-act"
                  :aria-label="`Keep ${row.name}`"
                  data-testid="place-remove-cancel"
                  @click="keep(row.geoId)"
                >Keep it</button>
              </template>
              <button
                v-else
                type="button"
                class="blo-act"
                :aria-label="`Remove ${row.name}`"
                data-testid="place-remove"
                @click="ask(row.geoId)"
              >Remove</button>
            </template>
          </span>
          <SetCountyDrawer
            v-if="openGeoId === row.geoId"
            class="p-drawer"
            :geo-id="row.geoId"
            :name="row.name"
            :state-name="row.stateName"
            :cells="cellsFor(row.geoId)"
            :index="i"
            :total="rows.length"
            :sort-label="`rank in ${name}`"
            :place-href="placeHref(row.geoId)"
            @close="openGeoId = ''"
            @prev="openGeoId = rows[i - 1]?.geoId ?? openGeoId"
            @next="openGeoId = rows[i + 1]?.geoId ?? openGeoId"
            @show-on-map="emit('show-on-map', row.geoId)"
          />
        </li>
      </ol>
    </template>

    <!-- One live region for what the last press did, with its Undo in it, the
         way the Datasets tab says it (DP-A2). -->
    <p v-if="feedback" class="p-feedback" role="status" data-testid="places-feedback">
      {{ feedback }}
      <button
        v-if="undoable && canEdit"
        ref="undoButton"
        type="button"
        class="blo-act blo-act--write"
        data-testid="places-undo"
        @click="undo"
      >Undo</button>
    </p>
    <p v-if="error" class="state-note error" role="alert" data-testid="places-error">{{ error }}</p>

    <section v-if="others.length" class="p-others" data-testid="places-others">
      <p class="blo-type-meta">This set also holds other selections. They are kept, but cannot be opened here yet.</p>
      <ul>
        <li v-for="other in others" :key="other.id" data-testid="places-other">
          {{ other.name }} — {{ countiesLine(other.places.length) }}
        </li>
      </ul>
    </section>
  </section>
</template>

<script setup lang="ts">
/**
 * The places a working set holds, in order (PP-A4).
 *
 * A set can store several selections; this shows the default one and names the
 * rest (decided 2026-12-25: a list in the data, one in the interface). It
 * holds no places of its own — `useSetPlaces` does, up on the page — and it
 * fetches no numbers: the index and the drawer's cells are the ones the
 * Counties tab already has.
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import SetCountyDrawer from '@/components/SetCountyDrawer.vue'
import { contextCell, type JoinedColumn } from '@/lib/countyJoin'
import { getCountyByGeoId, initCountyLookup } from '@/lib/countyLookup'
import { readable } from '@/lib/layerStats'
import {
  SELECTION_NAME_MAX,
  loadPlaces,
  placesReady,
  placesSet,
  type Selection,
  type SelectionChange,
} from '@/lib/selections'

const props = defineProps<{
  setSlug: string
  /** The selection's own name. */
  name: string
  /** GEOIDs, in rank order. */
  places: string[]
  others: Selection[]
  /** Why the last change was refused. '' when it was not. */
  error: string
  canEdit: boolean
  /** Are the other tabs filtered to these? */
  only: boolean
  /** The derived column to print beside each county, or null. */
  index: { label: string; values: JoinedColumn['values'] } | null
  /** The Counties tab's layers, its reader of them, and the derived columns. */
  layers: { id: string; name: string }[]
  valuesFor: (id: string) => { values: Record<string, number>; loading?: boolean }
  columns: JoinedColumn[]
  change: (change: SelectionChange) => Promise<boolean>
  rename: (name: string) => Promise<boolean>
}>()

const emit = defineEmits<{
  'update:only': [on: boolean]
  'show-on-map': [geoId: string]
}>()

interface Row {
  geoId: string
  name: string
  stateName: string
}

// The lookup is a module cache, not a ref: without this a direct visit would
// keep the GEOIDs it drew before the names arrived.
const named = ref(false)
onMounted(async () => {
  try {
    await initCountyLookup()
    named.value = true
  } catch {
    // The GEOID stands in, as it does in the county table.
  }
})

const rows = computed<Row[]>(() =>
  props.places.map(geoId => {
    const known = named.value ? getCountyByGeoId(geoId) : undefined
    return {
      geoId,
      name: known ? `${known.name}, ${known.stateAbbr}` : geoId,
      stateName: known?.stateName ?? '',
    }
  }),
)

// Only the empty state says where an Add goes, so only it asks.
watch(
  () => props.canEdit && props.places.length === 0,
  asks => asks && void loadPlaces(),
  { immediate: true },
)
const addsElsewhere = computed(() => placesReady.value && placesSet.value?.slug !== props.setSlug)

function countiesLine(n: number): string {
  return `${n.toLocaleString()} ${n === 1 ? 'county' : 'counties'}`
}

// --- One county, opened ------------------------------------------------------

const openGeoId = ref('')

function cellsFor(geoId: string): { id: string; name: string; value: string; blank: boolean }[] {
  return [
    ...props.layers.map(layer => {
      const { values, loading } = props.valuesFor(layer.id)
      const value = values[geoId]
      const blank = typeof value !== 'number'
      return { id: layer.id, name: layer.name, value: blank ? (loading ? '…' : '—') : readable(value), blank }
    }),
    ...props.columns.map(column => ({
      id: column.id,
      name: column.name,
      value: contextCell(column.values, geoId),
      blank: !column.values?.has(geoId),
    })),
  ]
}

function placeHref(geoId: string): string {
  return `/place?geoid=${encodeURIComponent(geoId)}&set=${encodeURIComponent(props.setSlug)}`
}

// --- Changing the list ---------------------------------------------------------

/** As long as the Datasets tab's Undo stands (DP-A2). */
const UNDO_MS = 60_000

const list = ref<HTMLElement | null>(null)
const undoButton = ref<HTMLButtonElement | null>(null)
const removing = ref('')
const feedback = ref('')
const undoable = ref<{ row: Row; order: string[] } | null>(null)
let undoTimer: ReturnType<typeof setTimeout> | undefined
onBeforeUnmount(() => clearTimeout(undoTimer))

function forgetUndo(): void {
  clearTimeout(undoTimer)
  undoable.value = null
}

/** Every one of these presses moves or replaces the button that was pressed,
 *  which drops the keyboard's place on the page. Put it back. */
async function focusIn(geoId: string, ...testids: string[]): Promise<void> {
  await nextTick()
  const row = list.value?.children[props.places.indexOf(geoId)]
  for (const id of testids) {
    const button = row?.querySelector<HTMLButtonElement>(`[data-testid="${id}"]:not(:disabled)`)
    if (button) return button.focus()
  }
}

async function move(from: number, by: -1 | 1): Promise<void> {
  const order = [...props.places]
  const row = rows.value[from]
  if (!row || !order[from + by]) return
  order.splice(from, 1)
  order.splice(from + by, 0, row.geoId)
  forgetUndo()
  feedback.value = ''
  const done = props.change({ order })
  void focusIn(row.geoId, ...(by < 0 ? ['place-up', 'place-down'] : ['place-down', 'place-up']))
  if (await done) feedback.value = `Moved ${row.name} to ${from + by + 1} of ${order.length}.`
}

function ask(geoId: string): void {
  removing.value = geoId
  void focusIn(geoId, 'place-remove-confirm')
}

function keep(geoId: string): void {
  removing.value = ''
  void focusIn(geoId, 'place-remove')
}

async function removeOne(row: Row): Promise<void> {
  const order = [...props.places]
  removing.value = ''
  if (openGeoId.value === row.geoId) openGeoId.value = ''
  forgetUndo()
  feedback.value = ''
  if (!(await props.change({ remove: [row.geoId] }))) return
  feedback.value = `Removed ${row.name}.`
  undoable.value = { row, order }
  undoTimer = setTimeout(forgetUndo, UNDO_MS)
  await nextTick()
  // Only if the press left the keyboard nowhere; a reader who has moved on
  // is not pulled back.
  if (document.activeElement === document.body) undoButton.value?.focus()
}

/** Back where it was, not on the end — and an `order` drops nothing, so a
 *  county added meanwhile stays. */
async function undo(): Promise<void> {
  const last = undoable.value
  if (!last) return
  forgetUndo()
  feedback.value = ''
  if (await props.change({ add: [last.row.geoId], order: last.order })) {
    feedback.value = `${last.row.name} is back.`
    void focusIn(last.row.geoId, 'place-remove')
  } else {
    // Still removed, so still worth offering.
    feedback.value = `Removed ${last.row.name}.`
    undoable.value = last
    undoTimer = setTimeout(forgetUndo, UNDO_MS)
  }
}

// --- Its name -------------------------------------------------------------------

const naming = ref(false)
const draftName = ref('')
const nameInput = ref<HTMLInputElement | null>(null)
const renameButton = ref<HTMLButtonElement | null>(null)

async function startNaming(): Promise<void> {
  draftName.value = props.name
  naming.value = true
  await nextTick()
  nameInput.value?.select()
}

async function stopNaming(): Promise<void> {
  naming.value = false
  await nextTick()
  renameButton.value?.focus()
}

async function saveName(): Promise<void> {
  const next = draftName.value.trim()
  if (!next) return
  void stopNaming()
  // Refused: reopen on what was typed, beside the sentence saying why.
  if (next !== props.name && !(await props.rename(next))) naming.value = true
}
</script>

<style scoped>
.set-places {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-top: 12px;
  min-width: 0;
}

.p-head,
.p-rename,
.p-feedback {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 10px;
}

.p-name {
  margin: 0;
  font-family: var(--blo-font-display);
  font-size: var(--blo-text-section);
  font-weight: 500;
  color: var(--blo-ink);
  overflow-wrap: anywhere;
}

.p-rename-label {
  display: flex;
  align-items: center;
  gap: 8px;
}

.p-input {
  min-width: 0;
  padding: 4px 8px;
  font: inherit;
  font-size: var(--blo-text-input);
  color: var(--blo-ink);
  background: #ffffff;
  border: 1px solid var(--blo-cream-divider);
  border-radius: 6px;
}

.p-only {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-left: auto;
  font-size: var(--blo-text-meta);
  color: var(--blo-ink);
  cursor: pointer;
}

.p-feedback,
.p-others p {
  margin: 0;
}

.p-list {
  margin: 0;
  padding: 0;
  list-style: none;
  border: 1px solid var(--blo-cream-divider);
  border-radius: 8px;
}

.p-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 12px;
  padding: 9px 12px;
  border-bottom: 1px solid var(--blo-cream-divider);
}

.p-row:last-child {
  border-bottom: none;
}

.p-rank {
  min-width: 1.6em;
  text-align: right;
  font-size: var(--blo-text-body);
  font-variant-numeric: tabular-nums;
  color: var(--blo-stone);
}

.p-main {
  display: flex;
  flex: 1 1 200px;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}

.p-county {
  font-size: var(--blo-text-body);
  color: var(--blo-ink);
  overflow-wrap: anywhere;
}

.p-value,
.p-feedback,
.p-others {
  font-size: var(--blo-text-meta);
  color: var(--blo-stone);
}

.p-value {
  font-variant-numeric: tabular-nums;
}

.p-acts {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
}

.p-move {
  padding: 2px 6px;
  line-height: 1.1;
}

.p-ask {
  font-size: var(--blo-text-meta);
  overflow-wrap: anywhere;
}

.p-drawer {
  flex: 1 1 100%;
}

.p-others ul {
  margin: 4px 0 0;
  padding-left: 18px;
}

.state-note {
  margin: 0;
  font-size: var(--blo-text-body);
  color: var(--blo-stone);
}

.state-note p {
  margin: 0 0 6px;
}

.state-note.error {
  color: var(--blo-orange-deep);
}
</style>
