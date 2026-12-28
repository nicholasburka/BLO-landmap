<template>
  <div v-if="columns.length" class="column-notices" data-testid="column-notices">
    <div v-for="column in columns" :key="column.id" class="column-notice" role="note" data-testid="column-notice">
      <p>
        <strong>{{ column.label }}</strong>
        {{ column.freshness === 'stale' ? 'is out of date.' : 'cannot be checked.' }}
        {{ meaning(column) }}
      </p>
      <span class="blo-actions column-notice-acts">
        <button
          v-if="column.rerun"
          type="button"
          class="blo-act"
          :disabled="!!rerunning"
          data-testid="column-notice-rerun"
          @click="emit('rerun', column)"
        >{{ rerunning === column.id ? 'Updating…' : 'Update the numbers' }}</button>
        <template v-if="asking === column.id">
          <span class="blo-type-unavailable">Remove “{{ column.label }}” from this set for good?</span>
          <button
            type="button"
            class="blo-act blo-act--write"
            :disabled="busy === column.id"
            data-testid="column-notice-remove-confirm"
            @click="emit('remove', column.id)"
          >{{ busy === column.id ? 'Removing…' : 'Remove it' }}</button>
          <button type="button" class="blo-act" @click="asking = ''">Keep it</button>
        </template>
        <button v-else type="button" class="blo-act" data-testid="column-notice-remove" @click="asking = column.id">
          Remove the column
        </button>
      </span>
    </div>
  </div>
</template>

<script setup lang="ts">
/**
 * A set's calculated columns that need a look, by name, above the table they
 * are in: what is wrong, whether the numbers can still be read, and the press
 * that settles it (P7-6). The header only points here.
 */
import { ref } from 'vue'
import type { DerivedColumn } from '@/lib/workingSets'

defineProps<{
  /** The ones that are not fresh. */
  columns: DerivedColumn[]
  /** Ids of the column being updated, and being removed, or ''. */
  rerunning?: string
  busy?: string
}>()

const emit = defineEmits<{ rerun: [DerivedColumn]; remove: [string] }>()

const asking = ref('')

function meaning(column: DerivedColumn): string {
  if (column.freshness === 'stale') {
    const why = column.staleNote ? `${column.staleNote.replace(/\.$/, '')}. ` : ''
    return `${why}The table still shows the old numbers.`
  }
  return column.rerun
    ? 'It was saved without a note of the data behind it, so we can’t tell if that data has changed since. Updating it records the data and settles it.'
    : 'It was saved without a note of the data behind it, so we can’t tell if that data has changed since. You can keep using it as it is, or remove it and measure it again.'
}
</script>

<style scoped>
/* The browsers' own notice: a white card with a hairline. */
.column-notices {
  display: grid;
  gap: 8px;
  margin: 0 0 12px;
}

.column-notice {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px 16px;
  padding: 8px 12px;
  font-size: var(--blo-text-meta);
  color: var(--blo-ink-soft, #2a2a2a);
  background: #ffffff;
  border: 1px solid var(--blo-cream-divider, #e0d9ca);
  border-radius: 6px;
}

.column-notice p {
  flex: 1 1 28rem;
  min-width: 0;
  max-width: 130ch;
  margin: 0;
}

.column-notice strong {
  font-weight: 600;
  color: var(--blo-ink, #111);
}

.column-notice-acts {
  gap: 8px;
}
</style>
