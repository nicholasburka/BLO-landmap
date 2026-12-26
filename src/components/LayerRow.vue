<template>
  <div class="layer-row" :class="[`layer-row--${density}`, `layer-row--${layer.kind}`]">
    <div class="layer-row-main">
      <label class="layer-row-label" :class="{ fixed }">
        <input
          v-if="!fixed"
          type="checkbox"
          :id="layer.id"
          :checked="checked"
          :disabled="disabled"
          @change="$emit('toggle', layer.id)"
        />
        <!-- The swatch is drawn as the SHAPE the layer draws — a dot, a
             stroke, an area — because that is the only thing in the row that
             says whether the overlay arrives as points, a corridor or a
             region (P5-24, P7-3, P7-9). A scored layer carries no colour at
             all: it is a gradient, and the legend reads it. -->
        <span
          v-if="layer.color"
          class="layer-row-swatch"
          :class="{
            'layer-row-swatch--line': layer.kind === 'line',
            'layer-row-swatch--state': layer.kind === 'state',
          }"
          data-testid="layer-row-swatch"
          :style="{ background: layer.color }"
          aria-hidden="true"
        />
        <span class="layer-row-name">{{ layer.name }}</span>
        <!-- DW-8: when this layer's data is from, everywhere the layer is
             named. The full sentence where there is room for it, the fewest
             words in a pane, the sentence on hover either way — `LensLegend`'s
             own split since P7-10. -->
        <span
          v-if="whenText"
          class="blo-type-meta layer-row-when"
          data-testid="layer-row-when"
          :title="layer.when ?? undefined"
        >{{ whenText }}</span>
        <span v-if="layer.geometry" class="layer-row-shape">{{ layer.geometry }}</span>
      </label>

      <!-- The tooltip, as a disclosure. An `ⓘ` that revealed the description
           on hover was unreachable by touch, positioned by a `setTimeout` over
           the whole document, and said nothing about the source or the year;
           this is the same words in the vocabulary the rest of the panel
           speaks (P9-13's Show). Outside the label on purpose: a button
           inside one is two controls for one press. -->
      <button
        v-if="hasDetails"
        type="button"
        class="blo-act layer-row-details"
        data-testid="layer-row-details"
        :aria-expanded="open"
        :aria-label="`Details about ${layer.name}`"
        @click.stop="open = !open"
      >Details</button>

      <!-- RU-3: one row, two views. A point (or line) layer that has
           per-county roll-ups is ONE dataset read two ways — *where things
           are* and *how many are here* — so it is one row with one checkbox
           and this switch, not two rows a reader has to know are related
           (Nick, 2026-12-09: *"i like the switch on the row"*).

           Buttons and `aria-pressed` rather than a radio pair: the control
           acts on the map the moment it is pressed, which is what a button
           is, and both states have to be readable at once — a radio group
           hides the alternative behind the one that is chosen. `.stop` so a
           press here never also reaches the row's own checkbox. -->
      <span
        v-if="rollupView"
        class="layer-row-views"
        role="group"
        :aria-label="`How to show ${layer.name}`"
        data-testid="layer-row-views"
      >
        <button
          type="button"
          class="layer-row-view"
          :class="{ 'layer-row-view--on': rollupView === 'points' }"
          :aria-pressed="rollupView === 'points'"
          data-testid="layer-row-view-points"
          @click.stop="$emit('set-view', layer.id, 'points')"
        >{{ drawnLabel }}</button>
        <button
          type="button"
          class="layer-row-view"
          :class="{ 'layer-row-view--on': rollupView === 'county' }"
          :aria-pressed="rollupView === 'county'"
          data-testid="layer-row-view-county"
          @click.stop="$emit('set-view', layer.id, 'county')"
        >By county</button>
      </span>

      <!-- Whatever this picker adds to a row: a load state, a measures
           disclosure, a count. -->
      <slot />

      <!-- DP-B5: into the set, from the row where the layer is named.
           Inside the component rather than through the slot, so the public
           map's Lens and every pane's layer list get it from one definition
           — the same argument this component exists for (DW-5).

           `requireSet`: nothing at all until a set is chosen. Thirty rows
           each offering "Add to a set ▾" would be thirty ways to open the
           one picker the bar above already has.

           A `~measure` or a roll-up adds the measure id AND its parent
           dataset when the set lacks it; `useCurrentSet.addLayers` does
           that, from the id alone. -->
      <AddToSetControl
        v-if="canAdd"
        class="layer-row-add"
        require-set
        :density="density"
        :layers="[layer.id]"
        :layer-names="[layer.name]"
        label="Add to set"
        in-label="In set ✓"
        :testid="`layer-row-add-${layer.id}`"
      />
    </div>

    <div v-if="open" class="layer-row-detail" data-testid="layer-row-detail">
      <p v-if="layer.description" class="layer-row-description">{{ layer.description }}</p>
      <p v-if="layer.source" class="blo-type-meta layer-row-source" data-testid="layer-row-source">{{ layer.source }}</p>
      <span v-if="layer.aboutHref || layer.dataHref" class="layer-row-links" data-testid="layer-row-links">
        <RouterLink v-if="layer.aboutHref" class="blo-type-action" :to="layer.aboutHref">About</RouterLink>
        <RouterLink v-if="layer.dataHref" class="blo-type-action" :to="layer.dataHref">Data</RouterLink>
      </span>
    </div>

    <!-- Scoring is the one thing only the wide density has room for, and only
         for a layer that is actually in the score. The host decides when
         (`showScoring`); the controls themselves have been their own
         component since P9-2b. -->
    <LayerScoringControls
      v-if="showScoring"
      :layer-id="layer.id"
      :layer-name="layer.name"
      :weight="weight ?? 5"
      :direction="direction ?? 'neutral'"
      :filter="filter ?? null"
      :range="range ?? { min: 0, max: 100 }"
      :unit="unit ?? ''"
      @update-weight="(id: string, w: number) => $emit('update-weight', id, w)"
      @update-direction="(id: string, d: string) => $emit('update-direction', id, d)"
      @update-filter="(id: string, f: ScoringFilter | null) => $emit('update-filter', id, f)"
    />
  </div>
</template>

<script setup lang="ts">
/**
 * One layer's row, in two densities (DW-5).
 *
 * `LayerControls` hand-wrote this block twelve times and `SetLayerList` four
 * more, and the two had drifted into different rows for the same layer: the
 * public map's carried a description, a source and About/Data links behind an
 * `ⓘ`, the pane's carried a swatch and a geometry word, and **neither carried
 * the year**. One component, two densities, so a row gains a field once.
 *
 *  - **`compact`** — a 288px pane over a canvas. The date in the fewest
 *    words, the sentence on hover.
 *  - **`full`** — the public map's Lens, which has the width for the sentence
 *    and for a weight slider under it.
 *
 * Both densities are the same ROW: the same order, the same disclosure, the
 * same words. What changes is how much of each one is spelled out — never
 * which facts a reader can reach, because "the pane shows less about a layer
 * than the main map does" is the defect this ticket opens with.
 *
 * The row owns its own styles in both densities, which is the one thing the
 * old shell did not: it was deliberately unstyled and leaned on each host's
 * `.layer-item` rules, so the two lists could not help but look different.
 */
import { computed, ref } from 'vue'
import type { ScoringFilter } from '@/types/mapTypes'
import type { RowLayer } from '@/lib/layerRow'
import { drawnViewLabel } from '@/lib/rollupMeasures'
import LayerScoringControls from '@/components/LayerScoringControls.vue'
import AddToSetControl from '@/components/AddToSetControl.vue'

const props = withDefaults(
  defineProps<{
    /** The layer, flattened by `src/lib/layerRow.ts` — never a registry
     *  entry, a manifest entry or a config row, so one template draws all
     *  four. */
    layer: RowLayer
    checked: boolean
    /** Held while the layer's own data is on the way (P5-74). */
    disabled?: boolean
    /** Real, named, and nothing here can switch it: no checkbox at all,
     *  rather than one that does nothing (P9-6a). */
    fixed?: boolean
    density: 'full' | 'compact'
    /** Render the weight slider and direction toggle. The host decides —
     *  `LayerControls` asks "is scoring on AND is this layer in the score",
     *  which is a question about every selection array at once. */
    showScoring?: boolean
    direction?: string
    weight?: number
    /** The remaining three `LayerScoringControls` inputs, forwarded
     *  unchanged: the row owns the control, not its policy. */
    filter?: ScoringFilter | null
    range?: { min: number; max: number }
    unit?: string
    /**
     * RU-3: which of a drawn layer's two views this row is showing, which is
     * also whether it gets the switch at all.
     *
     * Null (the default) is "this layer has no county view" — a county layer,
     * a site overlay, or a point layer the server publishes no roll-up for —
     * and renders no control rather than one of two states that is a lie.
     * The host decides, because the question is about the manifest and the
     * selection, neither of which a row holds.
     */
    rollupView?: 'points' | 'county' | null
    /**
     * DP-B5: offer "Add" at all.
     *
     * On by default — and the control itself draws nothing without a session
     * and a current set, so "on" costs a logged-out reader nothing. The host
     * turns it OFF where adding is not a thing this list is for: a formula
     * being previewed (`SetLayerList`'s `readonly`), where the rows are terms
     * of an index rather than things to collect.
     */
    canAdd?: boolean
  }>(),
  { disabled: false, fixed: false, showScoring: false, rollupView: null, canAdd: true },
)

defineEmits<{
  toggle: [layerId: string]
  'update-weight': [layerId: string, weight: number]
  'update-direction': [layerId: string, direction: string]
  'update-filter': [layerId: string, filter: ScoringFilter | null]
  /** RU-3: the reader pressed Points or By county. */
  'set-view': [layerId: string, view: 'points' | 'county']
}>()

const open = ref(false)

/** Nothing to disclose is nothing to press: a layer with no description, no
 *  source and no page of its own gets no Details control rather than one
 *  that opens an empty box. */
const hasDetails = computed(
  () => !!(props.layer.description || props.layer.source || props.layer.aboutHref || props.layer.dataHref),
)

/** The date as this density prints it. '' renders no element — an untagged
 *  layer is not a defect, and 12 of 14 manifests are untagged today. */
const whenText = computed(() =>
  props.density === 'compact' ? (props.layer.whenShort ?? '') : (props.layer.when ?? ''),
)

/** RU-3: the switch's first state, named for what the layer actually draws —
 *  a layer of corridors reading "Points" would be describing the other half
 *  of the library. */
const drawnLabel = computed(() => drawnViewLabel(props.layer.kind))
</script>

<style scoped>
.layer-row {
  color: var(--blo-ink, #111);
}

.layer-row-main {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.4rem;
}

.layer-row-label {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  cursor: pointer;
  min-width: 0;
}

/* Nothing to press, so nothing that looks pressable. */
.layer-row-label.fixed {
  cursor: default;
}

.layer-row-name {
  overflow-wrap: anywhere;
}

/* The pane is a 288px panel over a canvas; the Lens is a column in a page. */
.layer-row--compact {
  font-size: var(--blo-text-meta);
}

.layer-row--full {
  margin: 10px 0;
}

.layer-row-swatch {
  width: 12px;
  height: 12px;
  border-radius: 3px;
  flex: none;
  border: 1px solid rgba(0, 0, 0, 0.15);
}

/* P5-24: a point layer's swatch is a dot. */
.layer-row--point .layer-row-swatch,
.layer-row--site .layer-row-swatch {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  border: 1.5px solid #fff;
  box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.25);
}

/* P7-3: a line layer's swatch is a stroke, not a dot — the one visual cue
   that says which of two overlays will draw as a corridor. */
.layer-row-swatch--line {
  width: 14px;
  height: 3px;
  border-radius: 2px;
  border: none;
  box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.25);
}

/* P7-9: a state layer's swatch is an AREA — a filled rectangle at the wash's
   own opacity inside a solid border, which is exactly the two paint layers
   the map draws for it. */
.layer-row-swatch--state {
  width: 14px;
  height: 10px;
  border-radius: 2px;
  border: none;
  opacity: 0.55;
  box-shadow: 0 0 0 1.5px currentColor;
}

/* True, and never the point: the size and colour come from
   `.blo-type-meta`, so only the numerals are set here. */
.layer-row-when {
  white-space: nowrap;
  font-feature-settings: "tnum";
}

.layer-row-shape {
  font-size: var(--blo-text-eyebrow);
  color: #6b7280;
}

/* RU-3: the two-state switch. Segmented — one border around both halves, a
   hairline between them — so it reads as one control with two states rather
   than as two buttons that happen to be adjacent. */
.layer-row-views {
  display: inline-flex;
  flex: none;
  border: 1px solid var(--blo-cream-divider, #e0d9ca);
  border-radius: 999px;
  overflow: hidden;
  background: #fff;
}

.layer-row-view {
  padding: 1px 7px;
  font: inherit;
  font-size: var(--blo-text-eyebrow);
  line-height: 1.6;
  color: #6b7280;
  background: none;
  border: none;
  cursor: pointer;
  white-space: nowrap;
}

.layer-row-view + .layer-row-view {
  border-left: 1px solid var(--blo-cream-divider, #e0d9ca);
}

.layer-row-view:hover {
  color: var(--blo-ink, #111);
}

.layer-row-view--on {
  background: var(--blo-green-deep, #1f7a2e);
  color: #fff;
}

.layer-row-view--on:hover {
  color: #fff;
}

/* DP-B5: the Add sits at the end of the row, after whatever the host put in
   the slot — the row reads name, date, shape, then what you can do with it. */
.layer-row-add {
  margin-left: auto;
}

/* The disclosure's own contents, indented under the row they belong to. */
.layer-row-detail {
  margin: 2px 0 6px 1.25rem;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.layer-row-description {
  margin: 0;
  font-size: var(--blo-text-caption);
  line-height: 1.45;
  color: var(--blo-ink-soft, #2a2a2a);
  overflow-wrap: anywhere;
}

.layer-row-source {
  margin: 0;
}

.layer-row-links {
  display: inline-flex;
  gap: 10px;
}
</style>
