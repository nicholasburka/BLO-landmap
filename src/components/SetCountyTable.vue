<template>
  <section class="counties" data-testid="set-counties">
    <p v-if="!cols.length" class="state-note" data-testid="counties-empty">
      This set names no county layers and has no derived columns, so there is nothing to show per
      county yet. Add a county layer to it, or weigh one into an index.
    </p>

    <template v-else>
      <p class="counties-line" data-testid="counties-line">
        {{ rows.length.toLocaleString() }}
        {{ rows.length === 1 ? 'county' : 'counties' }}, by
        <strong>{{ sortLabel }}</strong>.
        <!-- DP-A4: the cap, said out loud with the way past it. It was a
             silent `.slice(0, 250)` — a reader sorting 3,233 counties saw a
             complete-looking table that stopped. -->
        <template v-if="capped">
          <span data-testid="counties-cap">
            Showing {{ shown.length.toLocaleString() }} of {{ rows.length.toLocaleString() }}.
          </span>
          <button type="button" class="blo-act" data-testid="counties-show-all" @click="showAll = true">
            Show all
          </button>
        </template>
        <span class="counties-hint">Press a column to sort by it; press ⋯ for what it can do.</span>
        <!-- A Write in the Go/Show/Write grammar's sense of consequence? No:
             nothing is stored and nobody else sees it, so it is a Show. It
             carries EVERY row, which is why it sits beside the cap line. -->
        <button type="button" class="blo-act" data-testid="counties-download" @click="download">
          Download CSV
        </button>
        <!-- DP-D1: the Write beside the Show. Holding writes a row into the
             team's library, which is a different order of consequence from a
             file on somebody's disk — so it is `--write`, and on a DRAFT it
             is not offered at all: a dataset has no private state, so the
             honest control is the one that says to publish the set first. -->
        <template v-if="canHold && setSlug">
          <button
            v-if="setStatus === 'published' && !holdOpen"
            type="button"
            class="blo-act blo-act--write"
            data-testid="counties-hold"
            @click="holdOpen = true"
          >Hold as dataset</button>
          <button
            v-else-if="setStatus !== 'published'"
            type="button"
            class="blo-act"
            data-testid="counties-hold-publish-first"
            @click="emit('publish-first')"
          >Publish the set first</button>
        </template>
      </p>

      <!-- DP-D1: the form, under the line that offered it and above the table
           it is about — a reader checking "is this the table I mean" is
           looking at both. -->
      <HoldAsDatasetForm
        v-if="canHold && setSlug && holdOpen && setStatus === 'published'"
        :set-slug="setSlug"
        :set-name="setName || 'This working set'"
        :columns="holdChoices"
        :count-rows="countRows"
        @held="onHeld"
        @cancel="holdOpen = false"
      />

      <!-- DP-A4: a column's own controls, where its column is.
           They rendered only under the Map tab, so a reader looking at the
           number had to go and find the control for it on another tab. This
           sits above the table rather than inside the `<th>` on purpose: the
           table scrolls in its own box, and a popover anchored in a header
           cell is clipped by that box the moment it is taller than a row. -->
      <div v-if="openMenu" class="c-controls" role="group" :aria-label="`${openMenu.name} controls`" data-testid="county-col-controls">
        <strong class="c-controls-name">{{ openMenu.name }}</strong>
        <template v-if="openMenu.kind === 'derived'">
          <!-- P9-13: a WRITE. It recomputes on the server and rewrites the
               stored column — a different kind of thing from the Shows
               beside it. -->
          <button
            v-if="openMenu.controls?.canRerun"
            type="button"
            class="blo-act blo-act--write"
            :disabled="openMenu.controls.rerunning"
            data-testid="county-col-rerun"
            @click="emit('rerun', openMenu.id)"
          >{{ openMenu.controls.rerunning ? 'Measuring…' : 'Run again' }}</button>
          <button
            v-if="openMenu.controls?.layerId"
            type="button"
            class="blo-act"
            :aria-pressed="openMenu.controls.drawing"
            data-testid="county-col-draw"
            @click="emit('draw', openMenu.controls.layerId)"
          >{{ openMenu.controls.drawing ? 'Show the set’s layers' : 'Draw on the map' }}</button>
          <button
            v-if="openMenu.controls?.canWeigh"
            type="button"
            class="blo-act"
            :aria-pressed="openMenu.controls.weighing"
            :disabled="openMenu.controls.opening"
            data-testid="county-col-weigh"
            @click="emit('weigh', openMenu.id)"
          >{{ openMenu.controls.opening ? 'Opening…' : 'Weigh it differently' }}</button>
          <span
            v-else-if="openMenu.controls?.isIndex"
            class="blo-type-unavailable c-controls-why"
            data-testid="county-col-weigh-why"
          >Weigh it differently — needs a wider window, so the map can show what the weights do</span>
          <button type="button" class="blo-act" data-testid="county-col-rename" @click="emit('rename', openMenu.id)">
            Rename
          </button>
          <!-- A column is unrecoverable, so it asks first — the same two-step
               the Map tab's row uses, in the same words. -->
          <template v-if="confirmRemove">
            <span class="blo-type-unavailable c-controls-why" data-testid="county-col-remove-ask">
              Remove “{{ openMenu.name }}” for good?
            </span>
            <button
              type="button"
              class="blo-act blo-act--write"
              :disabled="openMenu.controls?.busy"
              data-testid="county-col-remove-confirm"
              @click="removeColumn(openMenu.id)"
            >{{ openMenu.controls?.busy ? 'Removing…' : 'Remove it' }}</button>
            <button type="button" class="blo-act" data-testid="county-col-remove-cancel" @click="confirmRemove = false">
              Keep it
            </button>
          </template>
          <button
            v-else
            type="button"
            class="blo-act"
            data-testid="county-col-remove"
            @click="confirmRemove = true"
          >Remove</button>
        </template>
        <template v-else>
          <button type="button" class="blo-act" data-testid="county-col-draw" @click="emit('draw', openMenu.id)">
            Draw on the map
          </button>
          <button type="button" class="blo-act" data-testid="county-col-look" @click="emit('look-at', openMenu.id)">
            Look at a layer
          </button>
        </template>
        <button type="button" class="blo-act" data-testid="county-col-close" @click="menu = ''">Close</button>
      </div>

      <div class="counties-scroll">
        <table class="counties-table">
          <thead>
            <tr>
              <th scope="col" class="c-name">
                <button type="button" class="c-sort" data-testid="county-sort" @click="sortBy('')">
                  County<span v-if="sort === ''" class="c-dir">{{ dir === 'asc' ? '▲' : '▼' }}</span>
                </button>
              </th>
              <!-- PP-A2: beside the name, so a wide set does not scroll it
                   out of reach. It names the reader's current set, which is
                   where a press goes even on another set's page. -->
              <th v-if="internalUser" scope="col" class="c-place" data-testid="county-place-head" :title="placeHead">
                <span class="c-place-head">{{ placeHead }}</span>
              </th>
              <th v-for="col in cols" :key="col.id" scope="col" class="c-num">
                <span class="c-head">
                  <!-- Sorting stays the header's own gesture: it is the one a
                       reader makes constantly, and the hint above has said so
                       since P11-5. The controls get their own disclosure. -->
                  <button
                    type="button"
                    class="c-sort"
                    :data-testid="`county-sort-${col.id}`"
                    @click="sortBy(col.id)"
                  >
                    {{ col.name }}<span v-if="sort === col.id" class="c-dir">{{ dir === 'asc' ? '▲' : '▼' }}</span>
                  </button>
                  <button
                    type="button"
                    class="c-menu"
                    :aria-expanded="menu === col.id"
                    :aria-label="`What “${col.name}” can do`"
                    :data-testid="`county-col-menu-${col.id}`"
                    @click="toggleMenu(col.id)"
                  >⋯</button>
                </span>
              </th>
            </tr>
          </thead>
          <tbody>
            <!-- DP-A4: the row opens the county. It was an inert `<tr>` with
                 no handler at all — 3,233 rows of numbers and nothing to
                 press. A button inside each cell would be 30,000 controls, so
                 the ROW is the control, with the keyboard equivalents a
                 clickable row owes. -->
            <tr
              v-for="row in shown"
              :key="row.geoId"
              class="c-row"
              :class="{ 'c-row--open': openGeoId === row.geoId }"
              tabindex="0"
              role="button"
              :aria-label="`Open ${row.name}`"
              :aria-pressed="openGeoId === row.geoId"
              data-testid="county-row"
              @click="openRow(row.geoId)"
              @keydown.enter.prevent="openRow(row.geoId)"
              @keydown.space.prevent="openRow(row.geoId)"
            >
              <th scope="row" class="c-name">{{ row.name }}</th>
              <td v-if="internalUser" class="c-place">
                <PlaceToggle compact :geo-id="row.geoId" :name="row.name" testid="county-place" />
              </td>
              <td v-for="col in cols" :key="col.id" class="c-num" :class="{ blank: row.cells[col.id] === null }">
                {{ print(row.cells[col.id], col) }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <!-- The county, opened. Under the table rather than over it: a reader
           who pressed a row is reading the row and this together. -->
      <SetCountyDrawer
        v-if="openRowData"
        :geo-id="openRowData.row.geoId"
        :name="openRowData.row.name"
        :state-name="openRowData.row.stateName"
        :cells="openRowData.cells"
        :index="openRowData.index"
        :total="rows.length"
        :sort-label="sortLabel"
        :place-href="placeHref(openRowData.row.geoId)"
        @close="openGeoId = ''"
        @prev="step(-1)"
        @next="step(1)"
        @show-on-map="emit('show-on-map', openRowData.row.geoId)"
      />

      <!-- P9-7's distinction, said once rather than guessed at per cell.
           RU-2's half of it: a 0 is a real number the server recorded inside
           the layer's coverage, a blank is a county the layer does not cover,
           and the two must not read the same. -->
      <p v-if="anyBlank" class="counties-key" data-testid="counties-key">
        <strong>—</strong> is measured-but-missing: nobody recorded a number for that county.
        <strong>0</strong> is a number — none of the thing, counted.
      </p>
    </template>
  </section>
</template>

<script setup lang="ts">
/**
 * What a working set says about each county (P11-5).
 *
 * The Data tab showed the set's ANCHOR table — for a set anchored on sites,
 * a list of sites; for a set of county layers, the sentence "this set is not
 * anchored on a table we hold". Neither answers *what does this set say about
 * a county*, which is the question a county-level set exists to answer.
 *
 * Nothing is fetched here. Every number already exists on the page: the
 * county layers are what the map is scoring, the derived columns came back
 * with the set, and a point layer's per-county count is the SERVER's measure
 * (`internal-<slug>~count`, RU-1/RU-2) read like any other county layer — so
 * this table, the analysis above it, the Layers list and the assistant are
 * all reading one number. RU-4 deleted the browser-side count that used to
 * fill this column.
 *
 * **DP-A4 made it a surface rather than a readout.** It rendered 3,233 rows
 * of numbers with no handler on any of them, its columns' own controls lived
 * on a different tab, and its 250-row cap was silent. Three things changed
 * and none of them computes anything new:
 *
 *  - a row opens the county, with every column's value and the two places to
 *    go from it (`SetCountyDrawer` — see its header on why not `CountyRail`);
 *  - a column's `⋯` offers what that column can do, beside the column;
 *  - the cap says what it is and can be lifted, and the download ignores it,
 *    because a file that quietly stopped at 250 of 3,233 would be worse than
 *    no file.
 */
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import SetCountyDrawer from '@/components/SetCountyDrawer.vue'
import PlaceToggle from '@/components/PlaceToggle.vue'
import { useAuth } from '@/composables/useAuth'
import { DEFAULT_SELECTION_NAME, placesSet } from '@/lib/selections'
import HoldAsDatasetForm, { type HoldColumnChoice } from '@/components/HoldAsDatasetForm.vue'
import { setCountyCsv, setCountyCsvFilename, type DerivedColumn, type HeldDataset } from '@/lib/workingSets'
import { getCountyByGeoId } from '@/lib/countyLookup'
import { readable } from '@/lib/layerStats'

/**
 * Rows rendered at once.
 *
 * The country is 3,215 counties and this table is five to ten columns wide,
 * so rendering all of it is thirty thousand cells for a page somebody is
 * going to sort and read the top of. Sorting is the mechanism for getting to
 * what you want; the line above the table says what you are looking at, and
 * DP-A4 added the way past it for the reader who wants the whole thing.
 */
const ROWS_SHOWN = 250

/**
 * DP-A4: what one derived column can do, as the Map tab's own row works it
 * out. Handed in rather than recomputed, so the two places a column's
 * controls appear cannot come to different conclusions about whether a
 * re-run is offered.
 */
export interface SetColumnControls {
  /** The column records what produced it AND its inputs have moved. */
  canRerun: boolean
  rerunning: boolean
  /** `''` when the column is not a layer — a measurement in miles is not. */
  layerId: string
  drawing: boolean
  /** A formula, and a window wide enough to show what the weights do. */
  canWeigh: boolean
  /** A formula, whether or not it can be weighed here. */
  isIndex: boolean
  weighing: boolean
  opening: boolean
  /** A rename or a remove is in flight for this column. */
  busy: boolean
}

const props = defineProps<{
  /** The set's analysable layers: county layers, and point layers as counts.
   *  `topic` is DP-C1's subject, carried so the hold form can say what the
   *  dataset will be filed under before it is written. */
  layers: { id: string; name: string; topic?: string | null }[]
  /** The set's derived columns, values and all. */
  columns: DerivedColumn[]
  /** Values for one layer id, and whether they have landed yet (RU-4). */
  valuesFor: (id: string) => { values: Record<string, number>; loading?: boolean }
  /** Every county any of the set's layers measures. */
  universe: string[]
  /** DP-A4: the set, for the file's title lines and the scoped place report. */
  setName?: string
  setSlug?: string
  /** DP-A4: one derived column's controls, as the Map tab works them out. */
  controlsFor?: (columnId: string) => SetColumnControls | null
  /** DP-D1: the set's standing. Holding is offered on a published set alone;
   *  on a draft the control says to publish it first. */
  setStatus?: 'draft' | 'published' | 'archived'
  /** DP-D1: whether this reader may hold it — the same owner-or-admin rule
   *  the lifecycle controls use, worked out by the host that knows who is
   *  asking. With no permission there is no control, rather than a press
   *  that can only be refused. */
  canHold?: boolean
}>()

const emit = defineEmits<{
  /** DP-A4: a derived column's own controls, pressed on its header. */
  rerun: [columnId: string]
  weigh: [columnId: string]
  rename: [columnId: string]
  'remove-column': [columnId: string]
  /** Draw a layer — a derived column's layer id, or a layer column's own id. */
  draw: [layerId: string]
  /** Take the free analyses to this layer. */
  'look-at': [layerId: string]
  /** Open the map on one county, framed. */
  'show-on-map': [geoId: string]
  /** DP-D1: a draft cannot be held, so the control sends the reader to the
   *  Publish control instead. */
  'publish-first': []
  /** DP-D1: the table was written into the library as a dataset. The host
   *  re-reads the layer manifest so the new layer draws. */
  held: [HeldDataset]
}>()

const { internalUser } = useAuth()

const placeHead = computed(() =>
  placesSet.value ? `${DEFAULT_SELECTION_NAME} in ${placesSet.value.name}` : 'Shortlist',
)

interface Col {
  id: string
  name: string
  unit: string
  /** RU-4: the measure behind this column has not arrived yet, so its cells
   *  say `…` rather than `—`. "Not here yet" and "nobody measured it" are
   *  different facts and a reader acts differently on them. */
  loading: boolean
  /** DP-A4: which controls the `⋯` offers. A raw layer can be drawn and
   *  looked at; a derived column can also be re-run, weighed, renamed and
   *  removed, because the set owns it. */
  kind: 'layer' | 'derived'
  /** DP-A4: the method sentence, for the file's title lines. */
  method: string
  /** DP-C1: what this column is about. Null on a derived column, which
   *  answers to no dataset's subject. */
  topic: string | null
  /** A 0-100 score the set computed, rather than a measurement read out of a
   *  file — what the hold form offers first and draws by default. */
  isIndex: boolean
}

const cols = computed<Col[]>(() => [
  ...props.layers.map(layer => {
    const got = props.valuesFor(layer.id)
    return {
      id: layer.id,
      name: layer.name,
      unit: '',
      loading: got.loading === true,
      kind: 'layer' as const,
      method: '',
      topic: layer.topic ?? null,
      isIndex: false,
    }
  }),
  ...props.columns.map(column => ({
    id: column.id,
    name: column.label,
    unit: column.unit,
    loading: false,
    kind: 'derived' as const,
    method: column.method,
    topic: null,
    // An index declares which end of its scale is good, which is what makes
    // it a layer; `rerun.type` is where the set records that (P7-8).
    isIndex: column.rerun?.type === 'composite' || column.unit === 'index',
  })),
])

/** One lookup per column, not one per cell: 250 rows × 8 columns is 2,000
 *  cell reads and `valuesFor` walks every county on every call. */
const valuesByCol = computed(() => {
  const out: Record<string, Record<string, number>> = {}
  for (const layer of props.layers) out[layer.id] = props.valuesFor(layer.id).values
  for (const column of props.columns) out[column.id] = column.values
  return out
})

interface Row {
  geoId: string
  name: string
  /** For the drawer's second line. '' when the lookup has no name. */
  stateName: string
  /** False when the lookup has no name and the GEOID is standing in. */
  named: boolean
  cells: Record<string, number | null>
}

const rows = computed<Row[]>(() => {
  const byCol = valuesByCol.value
  const geoIds = new Set(props.universe)
  // A derived column can carry a county no raw layer does — an index is
  // computed over its own inputs, and the universe is the raw layers'.
  for (const column of props.columns) for (const geoId of Object.keys(column.values)) geoIds.add(geoId)
  return [...geoIds].map(geoId => {
    const known = nameOf(geoId)
    const cells: Record<string, number | null> = {}
    for (const col of cols.value) {
      const raw = byCol[col.id]?.[geoId]
      // Absent is BLANK, never zero (RU-2): a county the layer does not cover
      // has no number, and writing a 0 in for it would be this page inventing
      // a measurement. A true zero arrives as a zero.
      cells[col.id] = typeof raw === 'number' ? raw : null
    }
    return {
      geoId,
      name: known ? `${known.name}, ${known.stateAbbr}` : geoId,
      stateName: known?.stateName ?? '',
      named: !!known,
      cells,
    }
  })
})

/** The county's name and state. Missing is fine — the GEOID stands in, the
 *  way it does everywhere else that names a county. */
function nameOf(geoId: string): { name: string; stateAbbr: string; stateName: string } | null {
  try {
    return getCountyByGeoId(geoId) ?? null
  } catch {
    return null
  }
}

/** '' is the county name; anything else is a column id. */
const sort = ref('')
const dir = ref<'asc' | 'desc'>('asc')

const sortLabel = computed(() => {
  if (!sort.value) return `county name, ${dir.value === 'asc' ? 'A–Z' : 'Z–A'}`
  const col = cols.value.find(c => c.id === sort.value)
  return `${col?.name ?? sort.value}, ${dir.value === 'desc' ? 'highest first' : 'lowest first'}`
})

function sortBy(id: string): void {
  if (sort.value === id) {
    dir.value = dir.value === 'asc' ? 'desc' : 'asc'
    return
  }
  sort.value = id
  // Highest first on a number, A–Z on the name: the useful direction for an
  // index is the top of it, and the useful direction for a name is the start.
  dir.value = id ? 'desc' : 'asc'
}

/** Every row in the order the table is reading them. The display cap is
 *  applied after this, and the download and the drawer's Previous/Next both
 *  walk THIS — so "next" means the next row of the sort, not the next row
 *  that happens to be rendered. */
const sorted = computed<Row[]>(() => {
  const key = sort.value
  const sign = dir.value === 'asc' ? 1 : -1
  return [...rows.value].sort((a, b) => {
    if (!key) {
      // A county we cannot NAME sorts after the ones we can, either way up.
      // Alphabetically a bare GEOID beats every letter, so the default sort
      // opened on "02063" — a page of numbers where the names should be.
      if (a.named !== b.named) return a.named ? -1 : 1
      return sign * a.name.localeCompare(b.name)
    }
    const av = a.cells[key]
    const bv = b.cells[key]
    // A county with no number sorts last whichever way the column is read:
    // "no measurement" is not a low score and must not top a descending sort
    // or bottom an ascending one as though it were one.
    if (av === null && bv === null) return a.name.localeCompare(b.name)
    if (av === null) return 1
    if (bv === null) return -1
    return sign * (av - bv)
  })
})

/** DP-A4: the reader asked for the whole thing. One way, not a page size. */
const showAll = ref(false)

const shown = computed<Row[]>(() => (showAll.value ? sorted.value : sorted.value.slice(0, ROWS_SHOWN)))

const capped = computed(() => sorted.value.length > shown.value.length)

const anyBlank = computed(() =>
  shown.value.some(row => cols.value.some(col => !col.loading && row.cells[col.id] === null)),
)

function print(value: number | null, col: Col): string {
  // RU-4: on the way, not missing.
  if (value === null) return col.loading ? '…' : '—'
  const n = readable(value)
  return col.unit === 'percent' ? `${n}%` : n
}

// --- DP-A4: a column's own controls ----------------------------------------

/** Which column's controls are open, by id. '' is none. */
const menu = ref('')

/** Whether that column's Remove has been asked and is awaiting its answer. */
const confirmRemove = ref(false)

function toggleMenu(id: string): void {
  menu.value = menu.value === id ? '' : id
  // A question asked about one column is not a question about the next.
  confirmRemove.value = false
}

function removeColumn(id: string): void {
  confirmRemove.value = false
  emit('remove-column', id)
}

/** A column that drops out from under the disclosure — a removed column, a
 *  re-run that renamed one — must not leave a panel of controls for it. */
watch(cols, list => {
  if (menu.value && !list.some(col => col.id === menu.value)) menu.value = ''
})

const openMenu = computed(() => {
  const col = cols.value.find(c => c.id === menu.value)
  if (!col) return null
  return {
    id: col.id,
    name: col.name,
    kind: col.kind,
    controls: col.kind === 'derived' ? props.controlsFor?.(col.id) ?? null : null,
  }
})

// --- DP-A4: one county, opened from its row --------------------------------

const openGeoId = ref('')

function openRow(geoId: string): void {
  openGeoId.value = openGeoId.value === geoId ? '' : geoId
}

/** The open county, its place in the sort, and every column printed. */
const openRowData = computed(() => {
  if (!openGeoId.value) return null
  const index = sorted.value.findIndex(row => row.geoId === openGeoId.value)
  if (index < 0) return null
  const row = sorted.value[index]
  return {
    row,
    index,
    cells: cols.value.map(col => ({
      id: col.id,
      name: col.name,
      value: print(row.cells[col.id], col),
      blank: row.cells[col.id] === null,
    })),
  }
})

/** A county that leaves the table — a filter, a column removed — must not
 *  leave a drawer open on it. */
watch(sorted, list => {
  if (openGeoId.value && !list.some(row => row.geoId === openGeoId.value)) openGeoId.value = ''
})

/** Previous/Next walk the sort on screen, past the display cap: the cap is
 *  about rendering thirty thousand cells, not about which counties exist. */
function step(by: -1 | 1): void {
  const here = openRowData.value
  if (!here) return
  const next = sorted.value[here.index + by]
  if (next) openGeoId.value = next.geoId
}

/** The place report, scoped to this set when the host named one — eleven
 *  sources instead of forty (P11-8). */
function placeHref(geoId: string): string {
  const scope = props.setSlug ? `&set=${encodeURIComponent(props.setSlug)}` : ''
  return `/place?geoid=${encodeURIComponent(geoId)}${scope}`
}

// --- DP-A4: the file -------------------------------------------------------

let objectUrl = ''

/** A blob URL outlives the component that made it until it is revoked, and a
 *  3,233-row CSV is not a thing to leak on every tab switch (`CompareView`'s
 *  own rule). */
onBeforeUnmount(() => {
  if (objectUrl) URL.revokeObjectURL(objectUrl)
  objectUrl = ''
})

// --- DP-D1: the table, held as a dataset -----------------------------------

/** Whether the form is open. One form, under the line that offered it. */
const holdOpen = ref(false)

/** The columns the form offers — the table's own, so what a reader ticks is
 *  what they are looking at. */
const holdChoices = computed<HoldColumnChoice[]>(() =>
  cols.value.map(col => ({
    id: col.id,
    name: col.name,
    kind: col.kind,
    isIndex: col.isIndex,
    topic: col.topic,
  })),
)

/**
 * How many counties a set of columns covers between them.
 *
 * The form's sentence has to agree with the table above it, so the count is
 * THIS table's rows and not a number the server would work out later: a row
 * is a county any chosen column has a number for.
 */
function countRows(columnIds: readonly string[]): number {
  if (!columnIds.length) return 0
  const byCol = valuesByCol.value
  const geoIds = new Set<string>()
  for (const id of columnIds) for (const geoId of Object.keys(byCol[id] ?? {})) geoIds.add(geoId)
  return geoIds.size
}

/** Held. The form keeps its success line (the two links are the point), so
 *  this only passes the news up for the manifest re-read. */
function onHeld(dataset: HeldDataset): void {
  emit('held', dataset)
}

function download(): void {
  const csv = setCountyCsv({
    setName: props.setName || 'This working set',
    columns: cols.value.map(col => ({ id: col.id, name: col.name, unit: col.unit, method: col.method })),
    // EVERY row in the current order, not the page: see `setCountyCsv`.
    rows: sorted.value,
    sortLabel: sortLabel.value,
  })
  if (objectUrl) URL.revokeObjectURL(objectUrl)
  objectUrl = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = objectUrl
  link.download = setCountyCsvFilename(props.setName || 'working set')
  link.click()
}
</script>

<style scoped>
.counties {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-top: 12px;
  min-width: 0;
}

.state-note {
  margin: 0;
  font-size: var(--blo-text-body);
  color: var(--blo-stone);
}

.counties-line {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 4px 8px;
  margin: 0;
  font-size: var(--blo-text-meta);
  color: var(--blo-stone);
}

.counties-line strong {
  color: var(--blo-ink);
  font-weight: 600;
}

.counties-hint {
  color: var(--blo-stone-soft);
}

/* DP-A4: the column's controls, named by their column. A control panel in a
   reference tier would compete with the table; `--control` is the tier this
   codebase gives a row of controls over something else. */
.c-controls {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 10px;
  padding: 8px 10px;
  border: 1px solid var(--blo-cream-divider);
  border-radius: 8px;
  font-size: var(--blo-text-meta);
}

.c-controls-name {
  color: var(--blo-ink);
  font-weight: 600;
}

.c-controls-why {
  font-size: var(--blo-text-meta);
}

/* The table scrolls in its own box — a set with ten columns must not make the
   page scroll sideways. */
.counties-scroll {
  overflow-x: auto;
  border: 1px solid var(--blo-cream-divider);
  border-radius: 8px;
}

.counties-table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--blo-text-meta);
  font-variant-numeric: tabular-nums;
}

.counties-table th,
.counties-table td {
  padding: 6px 10px;
  border-bottom: 1px solid var(--blo-cream-divider);
  text-align: left;
  white-space: nowrap;
}

.counties-table tbody tr:last-child th,
.counties-table tbody tr:last-child td {
  border-bottom: none;
}

.counties-table thead th {
  position: sticky;
  top: 0;
  background: var(--blo-cream, #f7f4ee);
  padding: 0;
  border-bottom: 1px solid var(--blo-cream-divider);
}

.c-head {
  display: flex;
  align-items: center;
  justify-content: flex-end;
}

.c-sort {
  width: 100%;
  padding: 7px 10px;
  font: inherit;
  font-size: var(--blo-text-meta);
  font-weight: 600;
  color: var(--blo-stone);
  text-align: inherit;
  background: none;
  border: none;
  cursor: pointer;
  white-space: nowrap;
}

.c-sort:hover {
  color: var(--blo-ink);
}

/* The disclosure. Quiet until hovered or opened, because there is one per
   column and they must not read as the header. */
.c-menu {
  flex-shrink: 0;
  padding: 7px 8px 7px 0;
  font: inherit;
  line-height: 1;
  color: var(--blo-stone-soft);
  background: none;
  border: none;
  cursor: pointer;
}

.c-menu:hover,
.c-menu[aria-expanded='true'] {
  color: var(--blo-green-deep);
}

.c-dir {
  margin-left: 5px;
  color: var(--blo-green-deep);
  font-size: var(--blo-text-eyebrow);
}

.c-name {
  font-weight: 500;
  color: var(--blo-ink);
}

.counties-table thead .c-place {
  padding: 7px 10px;
}

/* Named after a set, whose name can be a sentence: two lines, narrow, so the
   column costs the numbers beside it as little as it can. */
.c-place-head {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  max-width: 8rem;
  overflow: hidden;
  font-weight: 600;
  line-height: 1.25;
  white-space: normal;
  color: var(--blo-stone);
}

.c-num {
  text-align: right;
}

thead .c-num .c-sort {
  text-align: right;
}

.c-num.blank {
  color: var(--blo-stone-soft);
}

/* DP-A4: the row is the control, so it has to look like one. */
.c-row {
  cursor: pointer;
}

.c-row:hover,
.c-row:focus-visible {
  background: var(--blo-cream, #f7f4ee);
}

.c-row--open {
  background: var(--blo-cream, #f7f4ee);
  box-shadow: inset 3px 0 0 var(--blo-green-deep, #1f4332);
}

.counties-key {
  margin: 0;
  font-size: var(--blo-text-meta);
  color: var(--blo-stone);
}

.counties-key strong {
  color: var(--blo-ink);
  font-variant-numeric: tabular-nums;
}

@media (max-width: 640px) {
  .counties-table {
    font-size: var(--blo-text-meta);
  }
}
</style>
