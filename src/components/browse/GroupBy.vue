<script setup lang="ts">
/**
 * "Grouped by [Publisher ▾]" — one control on the result line (UX audit
 * 2026-11-27, structural change 2).
 *
 * It replaces GroupControl's row of four buttons above the filters, which
 * repeated four filter-row headings under other names (Organization for
 * Publisher, Geography for Anywhere). P6-3 chose buttons so the words could
 * be read without opening a menu; now the same words head the filter rows,
 * so a menu repeats nothing — and a grouping is a presentation choice about
 * the result list, which is where this sits.
 */
const props = defineProps<{
  modelValue: string
  options: { id: string; label: string }[]
  /** What is being grouped, for a screen reader: "Group the datasets by". */
  label: string
  /**
   * DW-9: the result order, alongside the grouping — "Ordered by
   * [Catalog order]" on the same result line. Optional: a browser with
   * nothing to order by (the docs browser, today) renders only "Grouped by",
   * so this component's other caller is untouched.
   */
  order?: string
  orderOptions?: { id: string; label: string }[]
  /** For a screen reader: "Order the datasets by". */
  orderLabel?: string
}>()

const emit = defineEmits<{ 'update:modelValue': [string]; 'update:order': [string] }>()

function pick(event: Event): void {
  emit('update:modelValue', (event.target as HTMLSelectElement).value)
}

function pickOrder(event: Event): void {
  emit('update:order', (event.target as HTMLSelectElement).value)
}
</script>

<template>
  <label class="group-by" data-testid="group-by">
    <span class="group-by-label">Grouped by</span>
    <select class="blo-select" :aria-label="label" :value="modelValue" data-testid="group-select" @change="pick">
      <option v-for="option in options" :key="option.id" :value="option.id">{{ option.label }}</option>
    </select>
  </label>
  <label v-if="props.orderOptions && props.orderOptions.length" class="group-by" data-testid="order-by">
    <span class="group-by-label">Ordered by</span>
    <select
      class="blo-select"
      :aria-label="orderLabel ?? 'Order the results by'"
      :value="order"
      data-testid="order-select"
      @change="pickOrder"
    >
      <option v-for="option in props.orderOptions" :key="option.id" :value="option.id">{{ option.label }}</option>
    </select>
  </label>
</template>

<style scoped>
.group-by {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  color: var(--blo-stone, #6b6560);
}
</style>
