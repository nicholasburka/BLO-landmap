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
        <!-- The name tells one list from another, so there is nothing to rename
             it for until there is another. -->
        <button
          v-if="canEdit && others.length"
          ref="renameButton"
          type="button"
          class="blo-act"
          :aria-label="`Rename ${name}`"
          data-testid="places-rename"
          @click="startNaming"
        >Rename</button>
      </template>
      <RouterLink v-if="places.length > 1" :to="compareHref" class="blo-act" data-testid="places-compare">{{
        places.length > MAX_COMPARE_COUNTIES ? `Compare the first ${MAX_COMPARE_COUNTIES}` : 'Compare these'
      }}</RouterLink>
      <label v-if="places.length" class="p-only">
        <input
          type="checkbox"
          :checked="only"
          data-testid="places-only"
          @change="emit('update:only', ($event.target as HTMLInputElement).checked)"
        />
        Only marked places, on the Counties tab and the map
      </label>
    </div>
    <!-- Who sees this list, and who may change it: the set's own standing
         decides both, and nothing else on this tab says so. -->
    <p v-if="access" class="p-access" data-testid="places-access">{{ access }}</p>

    <div v-if="!rows.length" class="state-note" data-testid="places-empty">
      <p v-if="!canEdit">No county is marked in this set.</p>
      <template v-else>
        <p>
          Mark the counties you want to keep an eye on in this set — to compare them, show only them, or write about
          them.
        </p>
        <p class="blo-actions">
          <button type="button" class="blo-act" data-testid="places-go-counties" @click="emit('go', 'counties')">
            Mark from the Counties tab
          </button>
          <button v-if="hasMap" type="button" class="blo-act" data-testid="places-go-map" @click="emit('go', 'map')">
            Mark from the Map tab
          </button>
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
              <!-- No question first: the Undo below is why. -->
              <button
                type="button"
                class="blo-act"
                :aria-label="`Unmark ${row.name}`"
                data-testid="place-remove"
                @click="unmark(row.geoId, row.name)"
              >Unmark</button>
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

    <PlaceUndo v-if="removed && canEdit" :name="removed.name" testid="places-removed" @undo="undoLast" />
    <p v-if="feedback" class="p-feedback" role="status" data-testid="places-feedback">{{ feedback }}</p>
    <p v-if="error" class="state-note error" role="alert" data-testid="places-error">{{ error }}</p>

    <section v-if="others.length" class="p-others" data-testid="places-others">
      <p class="blo-type-meta">This set also has other lists of marked places. They are kept, but cannot be opened here yet.</p>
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
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { RouterLink } from 'vue-router'
import PlaceUndo from '@/components/PlaceUndo.vue'
import SetCountyDrawer from '@/components/SetCountyDrawer.vue'
import { MAX_COMPARE_COUNTIES } from '@/lib/compare'
import { contextCell, type JoinedColumn } from '@/lib/countyJoin'
import { getCountyByGeoId, initCountyLookup } from '@/lib/countyLookup'
import { readable } from '@/lib/layerStats'
import { SELECTION_NAME_MAX, type Removal, type Selection, type SelectionChange } from '@/lib/selections'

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
  /** Who can see and change these, as a sentence. '' to say nothing. */
  access?: string
  /** Compare, opened on these counties in this order. */
  compareHref: string
  /** Would the Map tab draw one? Not on a phone, nor with no layers. */
  hasMap: boolean
  /** The last county unmarked, while it can still be put back. */
  removed: Removal | null
  /** Are the other tabs filtered to these? */
  only: boolean
  /** The index (or calculated column) to print beside each county, or null. */
  index: { label: string; values: JoinedColumn['values'] } | null
  /** The Counties tab's layers, its reader of them, and the derived columns. */
  layers: { id: string; name: string }[]
  valuesFor: (id: string) => { values: Record<string, number>; loading?: boolean }
  columns: JoinedColumn[]
  change: (change: SelectionChange) => Promise<boolean>
  unmark: (geoId: string, name: string) => Promise<boolean>
  undo: () => Promise<boolean>
  rename: (name: string) => Promise<boolean>
}>()

const emit = defineEmits<{
  'update:only': [on: boolean]
  'show-on-map': [geoId: string]
  /** To a tab where a county can be marked. */
  go: [tab: 'counties' | 'map']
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

const list = ref<HTMLElement | null>(null)
const feedback = ref('')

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
  feedback.value = ''
  const done = props.change({ order })
  void focusIn(row.geoId, ...(by < 0 ? ['place-up', 'place-down'] : ['place-down', 'place-up']))
  if (await done) feedback.value = `Moved ${row.name} to ${from + by + 1} of ${order.length}.`
}

async function undoLast(): Promise<void> {
  const last = props.removed
  if (!last) return
  feedback.value = ''
  if (!(await props.undo())) return
  feedback.value = `${last.name} is marked again.`
  void focusIn(last.geoId, 'place-remove')
}

// "Moved to 2 of 3" is not the news once something else has happened, and an
// open county that has left the list is not open.
watch(
  () => props.places.length,
  () => {
    feedback.value = ''
    if (!props.places.includes(openGeoId.value)) openGeoId.value = ''
  },
)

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

.p-access {
  margin: 0;
}

.p-access,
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
