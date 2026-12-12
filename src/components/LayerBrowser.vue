<template>
  <div
    ref="rootEl"
    class="layer-browser"
    :class="`layer-browser--${density}`"
    data-testid="layer-browser"
    @keydown="onRootKeydown"
  >
    <!-- Search first, because 250 layers is not a list you read. Matches the
         layer's name, its dataset's name, its unit, its topic's plain words
         and its publisher — `layerBrowser.ts` decides, this only types. -->
    <div class="lb-search">
      <input
        ref="searchEl"
        v-model="query"
        type="search"
        class="lb-search-input"
        :placeholder="searchLabel"
        :aria-label="searchLabel"
        data-testid="layer-browser-search"
        @keydown.down.prevent="focusAt(0)"
      />
      <button
        v-if="query"
        type="button"
        class="blo-act lb-clear"
        data-testid="layer-browser-clear"
        @click="query = ''"
      >Clear</button>
    </div>

    <!-- The facets. Each row renders only when it would actually narrow
         something: one geometry in the whole library is not a choice, and a
         "Public map" toggle on a surface with no public layers is a control
         that does nothing. -->
    <div v-if="hasFacets" class="lb-facets" data-testid="layer-browser-facets">
      <span v-if="geometryChips.length > 1" class="lb-chips" role="group" aria-label="Shape">
        <button
          v-for="chip in geometryChips"
          :key="chip.id"
          type="button"
          class="lb-chip"
          :class="{ 'lb-chip--on': geometries.includes(chip.id) }"
          :aria-pressed="geometries.includes(chip.id)"
          data-testid="layer-browser-geometry"
          @click="toggleGeometry(chip.id)"
        >{{ chip.label }} <span class="lb-chip-count">{{ chip.count }}</span></button>
      </span>
      <span v-if="vintageChips.length > 1" class="lb-chips" role="group" aria-label="Covers">
        <button
          v-for="chip in vintageChips"
          :key="chip.id"
          type="button"
          class="lb-chip"
          :class="{ 'lb-chip--on': vintages.includes(chip.id) }"
          :aria-pressed="vintages.includes(chip.id)"
          data-testid="layer-browser-vintage"
          @click="toggleVintage(chip.id)"
        >{{ chip.label }} <span class="lb-chip-count">{{ chip.count }}</span></button>
      </span>
      <!-- DP-C2: a sub-filter, not a second list. The public layers are rows
           inside their own topic groups whether this is on or off; all this
           does is hide everything else. -->
      <button
        v-if="publicCount > 0 && publicCount < total"
        type="button"
        class="lb-chip lb-chip--public"
        :class="{ 'lb-chip--on': publicOnly }"
        :aria-pressed="publicOnly"
        data-testid="layer-browser-public"
        @click="publicOnly = !publicOnly"
      >Public map <span class="lb-chip-count">{{ publicCount }}</span></button>
    </div>

    <p class="blo-type-meta lb-summary" role="status" data-testid="layer-browser-summary">{{ summary }}</p>

    <ul v-if="groups.length" ref="listEl" class="lb-groups" data-testid="layer-browser-groups">
      <li v-for="group in groups" :key="group.id" class="lb-group">
        <button
          type="button"
          class="lb-group-head"
          :aria-expanded="isGroupOpen(group.id)"
          :data-group="group.id"
          data-testid="layer-browser-group"
          @click="toggleGroup(group.id)"
        >
          <span class="lb-arrow" :class="{ 'lb-arrow--open': isGroupOpen(group.id) }" aria-hidden="true">▶</span>
          <span class="lb-group-name">{{ group.label }}</span>
          <span class="lb-group-count" aria-hidden="true">·</span>
          <span class="lb-group-count" data-testid="layer-browser-group-count">{{ group.count }}</span>
        </button>

        <template v-if="isGroupOpen(group.id)">
          <p v-if="group.description" class="blo-type-meta lb-group-note" data-testid="layer-browser-group-note">
            {{ group.description }}
          </p>
          <ul class="lb-rows">
            <li
              v-for="node in group.datasets"
              :key="node.layer.row.id"
              class="lb-row"
              :class="{ 'lb-row--context': node.contextOnly }"
              data-testid="layer-browser-row"
            >
              <LayerRow
                :density="density"
                :layer="node.layer.row"
                :checked="isSelected(node.layer.row.id)"
                :fixed="mode === 'pick'"
                :can-add="canAdd && mode !== 'pick'"
                :disabled="noteOf(node.layer.row.id) === 'loading'"
                :show-scoring="!!scoringOf(node.layer.row.id)"
                :weight="scoringOf(node.layer.row.id)?.weight"
                :direction="scoringOf(node.layer.row.id)?.direction"
                :filter="scoringOf(node.layer.row.id)?.filter ?? null"
                :range="scoringOf(node.layer.row.id)?.range"
                :unit="scoringOf(node.layer.row.id)?.unit"
                :rollup-view="rollupViewOf(node.layer.row.id)"
                @toggle="onToggle"
                @set-view="(id: string, view: 'points' | 'county') => emit('set-view', id, view)"
                @update-weight="(id: string, w: number) => emit('update-weight', id, w)"
                @update-direction="(id: string, d: string) => emit('update-direction', id, d)"
                @update-filter="(id: string, f: ScoringFilter | null) => emit('update-filter', id, f)"
              >
                <!-- DW-1's disclosure, unchanged in words and behaviour from
                     the pane's library list: the measures are nested, not
                     siblings with near-identical names. -->
                <button
                  v-if="node.children.length"
                  type="button"
                  class="blo-act lb-measures"
                  :aria-expanded="isDatasetOpen(node)"
                  :data-testid="`layer-browser-measures-${node.layer.row.id}`"
                  @click.stop="toggleDataset(node.layer.row.id)"
                >{{ measuresLabel(node.children.length) }}</button>

                <span
                  v-if="noteOf(node.layer.row.id) === 'loading'"
                  class="blo-type-meta lb-note"
                  role="status"
                  data-testid="layer-browser-loading"
                >Loading…</span>
                <button
                  v-else-if="noteOf(node.layer.row.id) === 'error'"
                  type="button"
                  class="blo-act lb-note lb-note--error"
                  data-testid="layer-browser-error"
                  @click.stop="emit('retry', node.layer.row.id)"
                >Could not load — try again</button>

                <!-- Pick mode: the row IS the control, so it carries one
                     button and no checkbox. A set page's Add is a decision
                     that leaves the list, not a selection the list holds. -->
                <button
                  v-if="mode === 'pick'"
                  type="button"
                  class="blo-act blo-act--write lb-pick"
                  :data-pick="node.layer.row.id"
                  :data-testid="`layer-browser-pick-${node.layer.row.id}`"
                  @click.stop="emit('pick', node.layer)"
                >{{ pickLabel }}</button>
              </LayerRow>

              <ul v-if="node.children.length && isDatasetOpen(node)" class="lb-measures-list">
                <li
                  v-for="child in node.children"
                  :key="child.row.id"
                  class="lb-row lb-row--measure"
                  data-testid="layer-browser-measure"
                >
                  <LayerRow
                    :density="density"
                    :layer="child.row"
                    :checked="isSelected(child.row.id)"
                    :fixed="mode === 'pick'"
                    :can-add="canAdd && mode !== 'pick'"
                    :show-scoring="!!scoringOf(child.row.id)"
                    :weight="scoringOf(child.row.id)?.weight"
                    :direction="scoringOf(child.row.id)?.direction"
                    :filter="scoringOf(child.row.id)?.filter ?? null"
                    :range="scoringOf(child.row.id)?.range"
                    :unit="scoringOf(child.row.id)?.unit"
                    :rollup-view="rollupViewOf(child.row.id)"
                    @toggle="onToggle"
                    @set-view="(id: string, view: 'points' | 'county') => emit('set-view', id, view)"
                    @update-weight="(id: string, w: number) => emit('update-weight', id, w)"
                    @update-direction="(id: string, d: string) => emit('update-direction', id, d)"
                    @update-filter="(id: string, f: ScoringFilter | null) => emit('update-filter', id, f)"
                  >
                    <button
                      v-if="mode === 'pick'"
                      type="button"
                      class="blo-act blo-act--write lb-pick"
                      :data-pick="child.row.id"
                      :data-testid="`layer-browser-pick-${child.row.id}`"
                      @click.stop="emit('pick', child)"
                    >{{ pickLabel }}</button>
                  </LayerRow>
                </li>
              </ul>
            </li>
          </ul>
        </template>
      </li>
    </ul>

    <p v-else class="lb-empty" data-testid="layer-browser-empty">{{ emptyState }}</p>
  </div>
</template>

<script setup lang="ts">
/**
 * One layer browser, used everywhere layers are chosen (DP-C2, DP-C3).
 *
 * Four surfaces chose layers four ways. The public map's Lens listed 220
 * internal toggles in manifest order followed by seven hand-coded category
 * blocks — about 85 screens in a 394px scroller, with no search. The pane
 * listed "The library" and a collapsed "Public layers". The set page's Add
 * was a `<select>` of titles. The New working set picker was 234 flat rows.
 * Finding "what have we got on water" meant scrolling, four different ways.
 *
 * So the browser is the list: a search box, the taxonomy's fourteen topics as
 * collapsible sections in reading order with their counts, DW-1's nesting
 * inside each one, and chips for shape and vintage. The public layers are
 * rows inside their own topic groups — "Public map" is a sub-filter, not a
 * section — which is what makes People one group rather than two (DP-C4).
 *
 * ## What the host owns
 *
 * Everything about meaning. This component is handed `BrowserLayer`s and a
 * `selected` list and emits `toggle` or `pick`; it never reaches into map
 * state, never fetches, and holds no opinion about what a selection does.
 * That is what lets the same component be a map's layer switch, a pane's,
 * and a picker that adds to a set. The weight and direction controls are
 * `LayerRow`'s, shown for the rows the host says are in the score — the same
 * question `LayerControls` has always answered, because it spans every
 * selection array at once.
 *
 * ## Ships in the PUBLIC bundle
 *
 * Mounted by `LayerControls`, which the public map mounts. So it imports the
 * taxonomy, `layerBrowser.ts` and `LayerRow` and nothing that fetches; every
 * internal name arrives from the fetched manifest through its props (P5-5).
 */
import { computed, ref, watch } from 'vue'
import LayerRow from '@/components/LayerRow.vue'
import type { ScoringFilter } from '@/types/mapTypes'
import type { DrawnRowState } from '@/composables/useMapState'
import {
  NO_FILTERS,
  emptyStateFor,
  geometryChipsFor,
  groupLayers,
  openDatasetsFor,
  openGroupsFor,
  vintageChipsFor,
  withoutSavedViews,
  type BrowserLayer,
  type DatasetNode,
  type RowNote,
  type RowScoring,
} from '@/lib/layerBrowser'

const props = withDefaults(
  defineProps<{
    /** Everything choosable on this surface, flattened by the host. */
    layers: BrowserLayer[]
    /** The ids that are ON (toggle mode) — unused in pick mode, where a row
     *  already in the set says so through its own `Add to set` control. */
    selected?: string[]
    /**
     * `toggle` — the row's checkbox drives something on a map.
     * `pick` — the row is a choice that leaves the list (the set page's Add,
     * the New working set picker), so it carries a button and no checkbox.
     */
    mode?: 'toggle' | 'pick'
    density?: 'full' | 'compact'
    /**
     * Which surface this is, for remembering which groups the reader opened.
     * Per surface and per session: the public map's Lens and a pane are two
     * different readings of the same library, and reopening one must not
     * rearrange the other.
     */
    surface: string
    /** DP-B5's Add to set on each row. Off in pick mode, where the row's own
     *  button already is the add. */
    canAdd?: boolean
    pickLabel?: string
    searchLabel?: string
    /** Is this layer in the score, and with what — the host's question. */
    scoring?: (layerId: string) => RowScoring | null
    /** RU-3: each drawn layer's row, by id. */
    rollupRows?: Record<string, DrawnRowState>
    /** P5-74: a row's on-demand load state. */
    rowNote?: (layerId: string) => RowNote
    /** The year the vintage buckets are measured from. A parameter so a test
     *  is not tied to the day it runs — `dataDates`' own rule. */
    now?: number
  }>(),
  {
    selected: () => [],
    mode: 'toggle',
    density: 'full',
    canAdd: true,
    pickLabel: 'Add',
    searchLabel: 'Search layers',
  },
)

const emit = defineEmits<{
  /** Toggle mode: this row's checkbox moved. */
  toggle: [layerId: string]
  /** Pick mode: this row was chosen. The whole layer, because the host needs
   *  its `parent` — picking a measure adds the measure AND its dataset. */
  pick: [layer: BrowserLayer]
  'update-weight': [layerId: string, weight: number]
  'update-direction': [layerId: string, direction: string]
  'update-filter': [layerId: string, filter: ScoringFilter | null]
  'set-view': [layerId: string, view: 'points' | 'county']
  /** P5-74: "try again" after a layer's own data failed to load. */
  retry: [layerId: string]
}>()

const query = ref('')
const geometries = ref<string[]>([])
const vintages = ref<string[]>([])
const publicOnly = ref(false)

const rootEl = ref<HTMLElement | null>(null)
const listEl = ref<HTMLElement | null>(null)
const searchEl = ref<HTMLInputElement | null>(null)

/** The clock, read once. `props.now` wins so a spec can pin the year. */
const now = computed(() => props.now ?? new Date().getFullYear())

/** DP-C5: saved views are not layers, so they are not in anything counted,
 *  chipped or grouped here. */
const browsable = computed(() => withoutSavedViews(props.layers))

const filters = computed(() => ({
  ...NO_FILTERS,
  query: query.value,
  geometries: geometries.value,
  vintages: vintages.value,
  publicOnly: publicOnly.value,
}))

const groups = computed(() => groupLayers(browsable.value, filters.value, now.value))

const geometryChips = computed(() => geometryChipsFor(browsable.value))
const vintageChips = computed(() => vintageChipsFor(browsable.value, now.value))
const total = computed(() => browsable.value.length)
const publicCount = computed(() => browsable.value.filter(layer => layer.isPublic).length)
const hasFacets = computed(
  () =>
    geometryChips.value.length > 1 ||
    vintageChips.value.length > 1 ||
    (publicCount.value > 0 && publicCount.value < total.value),
)

const shown = computed(() => groups.value.reduce((count, group) => count + group.count, 0))

/** One line that reconciles: how many of how many, and how many groups —
 *  so a reader can tell a narrow filter from an empty library (DP-C7). */
const summary = computed(() => {
  if (!total.value) return 'No layers yet.'
  const noun = total.value === 1 ? 'layer' : 'layers'
  if (shown.value === total.value) return `${total.value} ${noun} in ${groups.value.length} topics`
  return `${shown.value} of ${total.value} ${noun}`
})

const emptyState = computed(() => emptyStateFor(filters.value))

const searching = computed(() => query.value.trim().length > 0)

const selectedSet = computed(() => new Set(props.selected))
const isSelected = (layerId: string): boolean => selectedSet.value.has(layerId)

const scoringOf = (layerId: string): RowScoring | null => props.scoring?.(layerId) ?? null
const noteOf = (layerId: string): RowNote => props.rowNote?.(layerId) ?? null

/** RU-3: the Points | By county switch, for a drawn layer that has one. */
const rollupViewOf = (layerId: string): 'points' | 'county' | null => {
  if (props.mode === 'pick') return null
  const row = props.rollupRows?.[layerId]
  return row && row.rollups.length > 0 ? row.view : null
}

// --- What is open ----------------------------------------------------------
//
// Two sets, both the reader's own decision, both remembered for the session.
// A running search opens everything WITHOUT touching them: a hit behind a
// collapsed heading is not a hit, and clearing the search must put the panel
// back the way the reader left it rather than the way a query left it.

const STORAGE_PREFIX = 'blo.layerBrowser.'

/** Session storage, which is absent in a private window and throws in a few
 *  browsers' privacy modes — so every read and write is guarded and the
 *  panel renders correctly with no stored value. */
function readRemembered(): string[] | null {
  try {
    const raw = window.sessionStorage.getItem(STORAGE_PREFIX + props.surface)
    const parsed = raw ? JSON.parse(raw) : null
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : null
  } catch {
    return null
  }
}

function remember(): void {
  try {
    window.sessionStorage.setItem(STORAGE_PREFIX + props.surface, JSON.stringify([...openGroups.value]))
  } catch {
    // A reader who cannot be remembered still gets a working browser.
  }
}

/**
 * Decided during setup, not in `onMounted`: a panel that renders collapsed
 * and then opens a group one tick later is a panel that jumps under the
 * reader's cursor, and the one thing a layer list must not do is move while
 * being read.
 */
const openGroups = ref<Set<string>>(
  new Set(readRemembered() ?? openGroupsFor(groups.value, props.selected, false)),
)
const openDatasets = ref<Set<string>>(new Set(openDatasetsFor(groups.value, props.selected, false)))

/**
 * Has the reader themselves opened or closed anything?
 *
 * Until they have, the mount rule below keeps applying as the library
 * arrives. The moment they do, it stops: `SetLayerList`'s own rule, and for
 * the same reason — a selection changing somewhere else on the map must not
 * reopen or reclose a group the reader has already decided about.
 */
const touched = ref(readRemembered() !== null)

/**
 * The manifest lands AFTER the first render on every surface, so the first
 * groups this sees are the public ones alone — and a reader who arrived on
 * `?layers=internal-…` has a layer selected whose group does not exist yet.
 * So the mount rule is re-applied while the reader has made no decision of
 * their own, rather than once at setup.
 */
watch(
  [() => browsable.value.length, () => props.selected.join(',')],
  () => {
    if (touched.value || !browsable.value.length) return
    openGroups.value = new Set(openGroupsFor(groups.value, props.selected, false))
    openDatasets.value = new Set(openDatasetsFor(groups.value, props.selected, false))
  },
)

const isGroupOpen = (id: string): boolean => searching.value || openGroups.value.has(id)

function toggleGroup(id: string): void {
  if (openGroups.value.has(id)) openGroups.value.delete(id)
  else openGroups.value.add(id)
  touched.value = true
  remember()
}

const isDatasetOpen = (node: DatasetNode): boolean =>
  searching.value || node.contextOnly || openDatasets.value.has(node.layer.row.id)

function toggleDataset(id: string): void {
  if (openDatasets.value.has(id)) openDatasets.value.delete(id)
  else openDatasets.value.add(id)
  touched.value = true
}

/** "1 measure", "9 measures" — the pane's own label, so the disclosure reads
 *  the same wherever a dataset is listed. */
function measuresLabel(count: number): string {
  return `${count} measure${count === 1 ? '' : 's'}`
}

function toggleGeometry(id: string): void {
  geometries.value = geometries.value.includes(id)
    ? geometries.value.filter(x => x !== id)
    : [...geometries.value, id]
}

function toggleVintage(id: string): void {
  vintages.value = vintages.value.includes(id)
    ? vintages.value.filter(x => x !== id)
    : [...vintages.value, id]
}

function onToggle(layerId: string): void {
  emit('toggle', layerId)
}

// --- Keyboard --------------------------------------------------------------
//
// One roving walk over the controls that are actually on screen, read off the
// DOM rather than kept in a parallel array: what is focusable depends on
// which groups are open and which datasets are expanded, and a second model
// of that is a second thing to get wrong.
//
// Space and Enter are left alone deliberately: a checkbox and a button both
// already do the right thing on both keys, and re-implementing them is how a
// list stops behaving like the rest of the page.

/** Group headings, row checkboxes and pick buttons, in document order. */
function focusables(): HTMLElement[] {
  const root = listEl.value
  if (!root) return []
  return [
    ...root.querySelectorAll<HTMLElement>('.lb-group-head, .lb-row > .layer-row input[type="checkbox"], .lb-pick'),
  ]
}

function focusAt(index: number): void {
  const items = focusables()
  if (!items.length) return
  const clamped = Math.max(0, Math.min(items.length - 1, index))
  items[clamped].focus()
}

function onRootKeydown(event: KeyboardEvent): void {
  const target = event.target as HTMLElement | null
  if (!target) return
  const inSearch = target === searchEl.value

  // "/" anywhere but a text field puts the cursor in the search box — the
  // one shortcut worth having in a panel whose first control is a search.
  if (event.key === '/' && !inSearch) {
    event.preventDefault()
    focusSearch()
    return
  }
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End') return
  if (inSearch) return // the input's own @keydown.down handles the way in

  const items = focusables()
  const at = items.indexOf(target)
  if (at === -1) return
  event.preventDefault()
  if (event.key === 'Home') return focusAt(0)
  if (event.key === 'End') return focusAt(items.length - 1)
  if (event.key === 'ArrowUp' && at === 0) return focusSearch()
  focusAt(at + (event.key === 'ArrowDown' ? 1 : -1))
}

function focusSearch(): void {
  searchEl.value?.focus()
  searchEl.value?.select()
}

defineExpose({ focusSearch })
</script>

<style scoped>
.layer-browser {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.lb-search {
  display: flex;
  align-items: center;
  gap: 6px;
}

.lb-search-input {
  flex: 1 1 auto;
  min-width: 0;
  padding: 5px 8px;
  font: inherit;
  font-size: var(--blo-text-meta);
  color: var(--blo-ink, #111);
  background: #fff;
  border: 1px solid var(--blo-cream-divider, #e0d9ca);
  border-radius: 6px;
}

.lb-search-input:focus-visible {
  outline: 2px solid var(--blo-green-deep, #1f7a2e);
  outline-offset: -1px;
}

.lb-clear {
  flex: none;
}

.lb-facets {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 6px;
}

.lb-chips {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 4px;
}

/* A chip is a filter, so it reads as a pill that can be pressed in — not as
   a button that goes somewhere. */
.lb-chip {
  padding: 1px 8px;
  font: inherit;
  font-size: var(--blo-text-eyebrow);
  line-height: 1.7;
  color: #4b5563;
  background: #fff;
  border: 1px solid var(--blo-cream-divider, #e0d9ca);
  border-radius: 999px;
  cursor: pointer;
  white-space: nowrap;
}

.lb-chip:hover {
  color: var(--blo-ink, #111);
}

.lb-chip--on {
  color: #fff;
  background: var(--blo-green-deep, #1f7a2e);
  border-color: var(--blo-green-deep, #1f7a2e);
}

.lb-chip-count {
  font-feature-settings: "tnum";
  opacity: 0.7;
}

.lb-chip--public {
  margin-left: auto;
}

.lb-summary {
  margin: 0;
}

.lb-groups,
.lb-rows,
.lb-measures-list {
  list-style: none;
  margin: 0;
  padding: 0;
}

.lb-groups {
  display: grid;
  gap: 2px;
}

/* The heading is the whole control: a reader presses the words, not a
   disclosure triangle 3px wide. */
.lb-group-head {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  padding: 4px 0;
  font: inherit;
  font-size: var(--blo-text-meta);
  font-weight: 600;
  color: var(--blo-ink, #111);
  background: none;
  border: none;
  cursor: pointer;
  text-align: left;
}

.lb-group-head:hover .lb-group-name {
  color: var(--blo-green-deep, #1f7a2e);
}

.lb-group-head:focus-visible {
  outline: 2px solid var(--blo-green-deep, #1f7a2e);
  outline-offset: 1px;
  border-radius: 4px;
}

.lb-arrow {
  display: inline-block;
  flex: none;
  font-size: 9px;
  color: #6b7280;
  transition: transform 0.15s ease;
}

.lb-arrow--open {
  transform: rotate(90deg);
}

.lb-group-count {
  font-size: var(--blo-text-eyebrow);
  font-weight: 400;
  color: #6b7280;
  font-feature-settings: "tnum";
}

.lb-group-note {
  margin: 0 0 2px 1.1rem;
}

.lb-rows {
  display: grid;
  gap: 1px;
  margin-left: 1.1rem;
}

/* DW-1: a measure reads as nested under its dataset by being indented under
   it, nothing else — `SetLayerList`'s own single rule. */
.lb-measures-list {
  margin-left: 1.25rem;
}

/* A dataset row the search did not match, carried in so its matching
   measures have a heading. Quieter, because it is not the answer. */
.lb-row--context > :deep(.layer-row) {
  opacity: 0.72;
}

.lb-measures,
.lb-pick {
  flex: none;
}

.lb-pick {
  margin-left: auto;
}

.lb-note {
  font-size: var(--blo-text-eyebrow);
  color: #6b6560;
  font-style: italic;
}

button.lb-note {
  padding: 0;
  border: none;
  background: none;
  font-family: inherit;
}

.lb-note--error {
  color: #b91c1c;
  cursor: pointer;
  text-decoration: underline;
  font-style: normal;
}

.lb-empty {
  margin: 4px 0;
  font-size: var(--blo-text-meta);
  color: var(--blo-stone, #6b6560);
}

/* The pane is a 288px panel over a canvas: the facets wrap rather than
   scroll, and the search is the full width of it. */
.layer-browser--compact .lb-group-head {
  font-size: var(--blo-text-eyebrow);
}

.layer-browser--compact .lb-rows {
  margin-left: 0.9rem;
}
</style>
