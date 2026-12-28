<template>
  <div class="text-no-wrap" :title="props.timestamp">
    <div>{{ rows.date }}</div>
    <div class="text-caption text-medium-emphasis">{{ rows.time }}</div>
  </div>
</template>

<script setup>
/**
 * a time in a table, on two rows, so its column is narrow: the date, then the time under it (the whole value is the
 * tooltip)
 */
import { computed } from 'vue';
import ComponentsUtils from './components.utils.js';

/**
 * props
 */
const props = defineProps({
  timestamp: { type: String, default: '' }, // as the server gives it, e.g. '2026-12-28T16:16:43.087Z'
});

const rows = computed(() => ComponentsUtils.getTimestampRows(props.timestamp));
</script>

<style scoped></style>
