<template>
  <section class="counties" data-testid="set-counties">
    <p v-if="!cols.length" class="state-note" data-testid="counties-empty">
      This set has no county layers and no index, so there is nothing to show per county yet. Add a county layer to
      it.
    </p>

    <template v-else>
      <p class="counties-line" data-testid="counties-line">
        <span>
          {{ rows.length.toLocaleString() }}
          {{ rows.length === 1 ? 'county' : 'counties' }}, by
          <strong>{{ sortLabel }}</strong>.
        </span>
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
        <span class="counties-hint">Press a column to sort by it; press ⋯ for more.</span>
        <!-- The table scrolls in its own box, which nothing else says. -->
        <span v-if="wider" class="counties-hint" data-testid="counties-wider">Scroll the table sideways for more columns.</span>
        <!-- A Write in the Go/Show/Write grammar's sense of consequence? No:
             nothing is stored and nobody else sees it, so it is a Show. It
             carries EVERY row, which is why it sits beside the cap line. -->
        <button type="button" class="blo-act" data-testid="counties-download" @click="download">
          Download CSV
        </button>
        <!-- DP-D1: a Write, beside the Show. It says in its words that the whole
             team gets it; filled is its form's Save, not this. On a DRAFT it
             is not offered at all: a dataset has no private state, so the
             honest control is the one that says to publish the set first. -->
        <template v-if="canHold && setSlug">
          <button
            v-if="setStatus === 'published' && !holdOpen"
            type="button"
            class="blo-act"
            data-testid="counties-hold"
            @click="holdOpen = true"
          >Save as a dataset for the team</button>
          <button
            v-else-if="setStatus !== 'published'"
            type="button"
            class="blo-act"
            data-testid="counties-hold-publish-first"
            @click="emit('publish-first')"
          >To save this as a dataset, publish the set first</button>
        </template>
        <!-- Said where the button was, so it is not looked for. -->
        <span v-if="holdPaused && setStatus === 'published'" class="blo-type-unavailable" data-testid="counties-hold-why">
          A dataset saves every county, so that is off while you are showing only these. Untick “Only marked places” to
          use it.
        </span>
        <button
          v-if="ranked && sort !== RANK"
          type="button"
          class="blo-act"
          data-testid="counties-rank-order"
          @click="sortBy(RANK)"
        >Back to rank order</button>
      </p>

      <!-- DP-D1: the form, under the line that offered it and above the table
           it is about — a reader checking "is this the table I mean" is
           looking at both. -->
      <HoldAsDatasetForm
        v-if="canHold && setSlug && holdOpen && setStatus === 'published'"
        :set-slug="setSlug"
        :set-name="setName || 'This set'"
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
            class="blo-act"
            :disabled="openMenu.controls.rerunning"
            data-testid="county-col-rerun"
            @click="emit('rerun', openMenu.id)"
          >{{ openMenu.controls.rerunning ? 'Updating…' : 'Update the numbers' }}</button>
          <button
            v-if="openMenu.controls?.layerId"
            type="button"
            class="blo-act"
            :aria-pressed="openMenu.controls.drawing"
            data-testid="county-col-draw"
            @click="emit('draw', openMenu.controls.layerId)"
          >{{ openMenu.controls.drawing ? 'Show the set’s layers' : 'Show on map' }}</button>
          <button
            v-if="openMenu.controls?.canWeigh"
            type="button"
            class="blo-act"
            :aria-pressed="openMenu.controls.weighing"
            :disabled="openMenu.controls.opening"
            data-testid="county-col-weigh"
            @click="emit('weigh', openMenu.id)"
          >{{ openMenu.controls.opening ? 'Opening…' : 'Change the weights' }}</button>
          <span
            v-else-if="openMenu.controls?.isIndex"
            class="blo-type-unavailable c-controls-why"
            data-testid="county-col-weigh-why"
          >Changing the weights needs a wider window, so the map can show what they do</span>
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
            Show on map
          </button>
          <button type="button" class="blo-act" data-testid="county-col-look" @click="emit('look-at', openMenu.id)">
            Layer statistics
          </button>
        </template>
        <button type="button" class="blo-act" data-testid="county-col-close" @click="menu = ''">Close</button>
      </div>

      <div ref="scrollBox" class="counties-scroll">
        <table ref="table" class="counties-table">
          <thead>
            <tr>
              <!-- "Only marked places": the order they were put in. -->
              <th v-if="ranked" scope="col" class="c-rank">
                <button
                  type="button"
                  class="c-sort"
                  title="Their order on the Marked places tab"
                  data-testid="county-sort-rank"
                  @click="sortBy(RANK)"
                >
                  Rank<span v-if="sort === RANK" class="c-dir">{{ dir === 'asc' ? '▲' : '▼' }}</span>
                </button>
              </th>
              <th scope="col" class="c-name">
                <button type="button" class="c-sort" data-testid="county-sort" @click="sortBy('')">
                  County<span v-if="sort === ''" class="c-dir">{{ dir === 'asc' ? '▲' : '▼' }}</span>
                </button>
              </th>
              <!-- PP-A2: beside the name, and only as wide as its mark, so it
                   costs the numbers nothing. -->
              <th
                v-if="internalUser"
                scope="col"
                class="c-place"
                title="The counties marked in this set"
                data-testid="county-place-head"
              >Marked</th>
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
                    {{ col.name }}<span v-if="unsound.has(col.id)" class="c-unsound" data-testid="county-col-unsound">{{ unsound.get(col.id) }}</span><span v-if="sort === col.id" class="c-dir">{{ dir === 'asc' ? '▲' : '▼' }}</span>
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
            <!-- DP-A4: the row opens the county, for a mouse. For a keyboard
                 and a screen reader the county's NAME does (its click bubbles
                 to the row): the row used to be the button, and the mark
                 inside it made one control nested in another. -->
            <tr
              v-for="row in shown"
              :key="row.geoId"
              class="c-row"
              :class="{ 'c-row--open': openGeoId === row.geoId }"
              data-testid="county-row"
              @click="openRow(row.geoId)"
            >
              <td v-if="ranked" class="c-rank" data-testid="county-rank">{{ row.rank }}</td>
              <th scope="row" class="c-name">
                <button
                  type="button"
                  class="c-open"
                  :aria-expanded="openGeoId === row.geoId"
                  :data-open-for="row.geoId"
                  data-testid="county-open"
                >{{ row.name }}</button>
              </th>
              <td v-if="internalUser" class="c-place">
                <PlaceToggle icon :geo-id="row.geoId" :name="row.name" testid="county-place" />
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
        ref="drawer"
        :geo-id="openRowData.row.geoId"
        :name="openRowData.row.name"
        :state-name="openRowData.row.stateName"
        :cells="openRowData.cells"
        :index="openRowData.index"
        :total="rows.length"
        :sort-label="sortLabel"
        :place-href="placeHref(openRowData.row.geoId)"
        @close="closeRow"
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
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import SetCountyDrawer from '@/components/SetCountyDrawer.vue'
import PlaceToggle from '@/components/PlaceToggle.vue'
import { useAuth } from '@/composables/useAuth'
import HoldAsDatasetForm, { type HoldColumnChoice } from '@/components/HoldAsDatasetForm.vue'
import { derivedFreshnessBadge, setCountyCsv, setCountyCsvFilename, type DerivedColumn, type HeldDataset } from '@/lib/workingSets'
import { getCountyByGeoId, initCountyLookup } from '@/lib/countyLookup'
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
  /** The reader could hold it, but the table is filtered and holding takes
   *  every county: say so where the button was. */
  holdPaused?: boolean
  /** PP-A4: the counties shown are these, in this order. Adds the Rank column
   *  and opens on it. Null when the table is not narrowed to marked places. */
  ranked?: string[] | null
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

/** Whether some of the columns are past the table's right edge. */
const scrollBox = ref<HTMLElement | null>(null)
const wider = ref(false)
const boxSizes = new ResizeObserver(() => {
  const box = scrollBox.value
  wider.value = !!box && box.scrollWidth > box.clientWidth + 2
})
watch(scrollBox, box => {
  boxSizes.disconnect()
  if (!box) return
  boxSizes.observe(box)
  if (box.firstElementChild) boxSizes.observe(box.firstElementChild)
}, { flush: 'post', immediate: true })
onBeforeUnmount(() => boxSizes.disconnect())

/** The calculated columns whose numbers need a look, and the word for why. */
const unsound = computed(
  () => new Map(props.columns.filter(c => derivedFreshnessBadge(c)).map(c => [c.id, derivedFreshnessBadge(c)])),
)

const { internalUser } = useAuth()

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
  /** Its place in `ranked`, from 1. 0 when the table is not ranked. */
  rank: number
  cells: Record<string, number | null>
}

// The lookup is a module cache, not a ref: without this a direct visit could
// keep the GEOIDs it drew before the names arrived.
const namesReady = ref(false)
onMounted(async () => {
  try {
    await initCountyLookup()
    namesReady.value = true
  } catch {
    // The GEOID stands in.
  }
})

const rows = computed<Row[]>(() => {
  void namesReady.value
  const rankOf = new Map((props.ranked ?? []).map((geoId, i) => [geoId, i + 1]))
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
      rank: rankOf.get(geoId) ?? 0,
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

/** Not a column id: those are slugs. */
const RANK = '#rank'

/** '' is the county name, `RANK` the marked places' own order; anything else
 *  is a column id. */
const sort = ref(props.ranked ? RANK : '')
const dir = ref<'asc' | 'desc'>('asc')

const sortLabel = computed(() => {
  if (sort.value === RANK) return dir.value === 'asc' ? 'rank' : 'rank, last first'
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
  dir.value = id && id !== RANK ? 'desc' : 'asc'
}

// "Show every county" takes the ranking with it, and "Only marked places"
// brings it back.
watch(
  () => !!props.ranked,
  on => {
    if (on || sort.value === RANK) {
      sort.value = on ? RANK : ''
      dir.value = 'asc'
    }
  },
)

/** Every row in the order the table is reading them. The display cap is
 *  applied after this, and the download and the drawer's Previous/Next both
 *  walk THIS — so "next" means the next row of the sort, not the next row
 *  that happens to be rendered. */
const sorted = computed<Row[]>(() => {
  const key = sort.value
  const sign = dir.value === 'asc' ? 1 : -1
  return [...rows.value].sort((a, b) => {
    if (key === RANK) return sign * (a.rank - b.rank)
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

const drawer = ref<InstanceType<typeof SetCountyDrawer> | null>(null)

/** The drawer is under the table, which can be 250 rows away: a press that
 *  opened it off the screen looked like a press that did nothing. */
async function openRow(geoId: string): Promise<void> {
  if (openGeoId.value === geoId) return closeRow()
  openGeoId.value = geoId
  await nextTick()
  drawer.value?.$el.scrollIntoView?.({ block: 'nearest' })
}

/** And back to the row it was opened from, or walked to. */
async function closeRow(): Promise<void> {
  const geoId = openGeoId.value
  openGeoId.value = ''
  await nextTick()
  const name = table.value?.querySelector<HTMLElement>(`[data-open-for="${geoId}"]`)
  name?.scrollIntoView?.({ block: 'nearest' })
  name?.focus({ preventScroll: true })
}

const table = ref<HTMLElement | null>(null)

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
    setName: props.setName || 'This set',
    columns: cols.value.map(col => ({ id: col.id, name: col.name, unit: col.unit, method: col.method })),
    // EVERY row in the current order, not the page: see `setCountyCsv`.
    rows: sorted.value,
    sortLabel: sortLabel.value,
  })
  if (objectUrl) URL.revokeObjectURL(objectUrl)
  objectUrl = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = objectUrl
  link.download = setCountyCsvFilename(props.setName || 'set')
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
  background: #ffffff;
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

/* A layer's name can be a sentence over a two-digit number. It wraps, so that
   the last column (usually the set's index) is not pushed out of sight. */
.c-num .c-sort {
  width: max-content;
  max-width: 11.5rem;
  white-space: normal;
  text-wrap: balance;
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

/* The same words the notice above the table uses for the same column. */
.c-unsound {
  display: block;
  font-size: var(--blo-text-eyebrow);
  font-weight: 500;
  color: var(--blo-orange-deep, #e0530b);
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

/* The county stays put while its numbers scroll sideways: a number with no
   name beside it is nobody's. Opaque, so nothing shows through. */
.counties-table .c-name {
  position: sticky;
  left: 0;
  z-index: 1;
  background: #ffffff;
  box-shadow: 1px 0 0 var(--blo-cream-divider);
}

.counties-table thead .c-name {
  z-index: 2;
  background: var(--blo-cream, #f7f4ee);
}

.counties-table .c-row:hover .c-name,
.counties-table .c-row--open .c-name {
  background: var(--blo-cream, #f7f4ee);
}

/* The name is the row's control. It reads as text until it is reached. */
.c-open {
  padding: 0;
  font: inherit;
  text-align: left;
  color: inherit;
  background: none;
  border: none;
  cursor: pointer;
}

.c-row:hover .c-open {
  text-decoration: underline;
}

.c-open:focus-visible {
  outline: 2px solid var(--blo-green-deep, #1f7a2e);
  outline-offset: 2px;
}

.counties-table .c-place {
  width: 1%;
  text-align: center;
}

.counties-table thead .c-place {
  padding: 7px 10px;
  font-weight: 600;
  color: var(--blo-stone);
}

.counties-table .c-rank {
  width: 1%;
  text-align: right;
}

.counties-table .c-num {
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

.c-row:hover {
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

  /* Half the screen is the numbers'. */
  .counties-table .c-name {
    max-width: 9.5rem;
    white-space: normal;
  }

  /* So that one whole column of numbers fits beside the names. */
  .c-num .c-sort {
    max-width: 7rem;
  }

  .c-open {
    min-height: 32px;
  }
}
</style>
