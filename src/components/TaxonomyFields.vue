<script setup lang="ts">
/**
 * The category select and the tag chips, shared by every filing form (P5-63).
 *
 * Four forms used to offer a bare "Category" text box, which is how the
 * library ended up with `demographics` beside `demographic` and
 * `primary-sources` beside `research`. There is one vocabulary now, so there
 * is one control for it: a select grouped by the two questions it answers
 * (what is this ABOUT / what is it FOR), and the chosen topic's own suggested
 * tags as chips beside a free-text box that still takes anything.
 *
 * Two v-models rather than one object, because the two fields are stored
 * separately everywhere they are used and a wrapper object would only have to
 * be unpacked again.
 */
import { computed } from 'vue'
import { PURPOSES, TOPICS, isPurpose, isTopic, tagChoicesFor, normalizeTag } from '@/config/taxonomy'

const props = withDefaults(
  defineProps<{
    /** A topic id, a purpose id, or a word the taxonomy does not know. */
    category: string
    /** Comma-separated, exactly as the forms have always stored them. */
    tags: string
    disabled?: boolean
    /** Distinguishes the controls when two of these are on one page. */
    label?: string
  }>(),
  { disabled: false, label: '' },
)

const emit = defineEmits<{
  (event: 'update:category', value: string): void
  (event: 'update:tags', value: string): void
}>()

const categoryLabel = computed(() => (props.label ? `${props.label} topic or purpose` : 'Topic or purpose'))
const tagsLabel = computed(() => (props.label ? `${props.label} tags` : 'Tags'))

/** A word already on the entry that the taxonomy has never heard of. Kept as
 *  an option so opening the form cannot silently retag somebody's entry. */
const unknownCategory = computed(() =>
  props.category && !isTopic(props.category) && !isPurpose(props.category) ? props.category : '',
)

const chosenTags = computed(() =>
  props.tags
    .split(',')
    .map(t => t.trim())
    .filter(Boolean),
)

/** The chips: the chosen topic's own tags first, then the cross-cutting ones.
 *  With no topic chosen there is nothing subject-specific to suggest, so only
 *  the cross-cutting ones show. */
const chips = computed(() => tagChoicesFor(props.category))

function isOn(tag: string): boolean {
  return chosenTags.value.some(t => normalizeTag(t) === tag)
}

function toggleTag(tag: string): void {
  if (props.disabled) return
  const next = isOn(tag) ? chosenTags.value.filter(t => normalizeTag(t) !== tag) : [...chosenTags.value, tag]
  emit('update:tags', next.join(', '))
}
</script>

<template>
  <select
    class="taxonomy-select blo-select"
    :value="category"
    :disabled="disabled"
    :aria-label="categoryLabel"
    data-testid="taxonomy-category"
    @change="emit('update:category', ($event.target as HTMLSelectElement).value)"
  >
    <option value="">No topic or purpose</option>
    <optgroup label="What it is about">
      <option v-for="topic in TOPICS" :key="topic.id" :value="topic.id" :title="topic.description">{{ topic.label }}</option>
    </optgroup>
    <optgroup label="What it is for">
      <option v-for="purpose in PURPOSES" :key="purpose.id" :value="purpose.id" :title="purpose.description">
        {{ purpose.label }}
      </option>
    </optgroup>
    <optgroup v-if="unknownCategory" label="Not one of our topics">
      <option :value="unknownCategory">{{ unknownCategory }}</option>
    </optgroup>
  </select>

  <!-- UX audit 2026-11-27, finding 9: the field first, in the same look as
       the fields above it, and the suggestions under it saying what they are
       — three control looks in 80px had become one job. -->
  <input
    :value="tags"
    type="text"
    class="taxonomy-tags"
    placeholder="Tags (comma-separated)"
    :aria-label="tagsLabel"
    :disabled="disabled"
    data-testid="taxonomy-tags"
    @input="emit('update:tags', ($event.target as HTMLInputElement).value)"
  />

  <div v-if="chips.length" class="tag-chips" data-testid="taxonomy-chips">
    <span class="tag-chips-label blo-type-meta">Suggested</span>
    <button
      v-for="chip in chips"
      :key="chip"
      type="button"
      class="tag-chip"
      :class="{ on: isOn(chip) }"
      :aria-pressed="isOn(chip)"
      :disabled="disabled"
      :data-chip="chip"
      @click="toggleTag(chip)"
    >
      {{ chip }}
    </button>
  </div>
</template>

<style scoped>
/* The same field as the form's own inputs (LinkDropForm / DocumentDropForm
   cannot reach in here: this component renders a fragment, so the parent's
   scoped rules never applied — which is why these two were native-looking). */
.taxonomy-select,
.taxonomy-tags {
  width: 100%;
  padding: 9px 10px;
  border: 1px solid var(--blo-cream-divider, #e0d9ca);
  border-radius: 6px;
  font: inherit;
  background: #fff;
  color: inherit;
  box-sizing: border-box;
}

.tag-chips {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.tag-chips-label {
  margin-right: 2px;
}

.tag-chip {
  border: 1px solid var(--blo-border, #d8d2c4);
  background: transparent;
  border-radius: 999px;
  padding: 2px 10px;
  font-size: var(--blo-text-caption);
  color: var(--blo-ink-muted, #6b6558);
  cursor: pointer;
}

.tag-chip:hover:not(:disabled) {
  border-color: var(--blo-ink, #2c2a26);
  color: var(--blo-ink, #2c2a26);
}

.tag-chip.on {
  background: var(--blo-ink, #2c2a26);
  border-color: var(--blo-ink, #2c2a26);
  color: #fff;
}

.tag-chip:disabled {
  opacity: 0.5;
  cursor: default;
}
</style>
