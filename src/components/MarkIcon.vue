<template>
  <!-- A flag: planted where a county is marked, an outline where it could be.
       It replaced a "+", which read as "add this row to something". -->
  <svg class="mark-icon" viewBox="0 0 16 16" width="14" height="14" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true" focusable="false">
    <path d="M3.5 14.5v-13" fill="none" />
    <path d="M3.5 2h9l-2 3.25 2 3.25h-9z" :fill="filled ? 'currentColor' : 'none'" />
  </svg>
</template>

<script setup lang="ts">
defineProps<{ filled?: boolean }>()
</script>
