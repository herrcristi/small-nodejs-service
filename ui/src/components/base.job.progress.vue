<template>
  <v-progress-linear
    class="job-progress"
    :model-value="props.percentage"
    :color="color"
    bg-color="grey"
    bg-opacity="0.05"
    height="26"
  >
    <span class="text-caption" :class="`text-${color}`">{{ shownPercentage }}%</span>
  </v-progress-linear>
</template>

<script setup>
/**
 * the progress of a job or of an inner job: a bar with its percentage, which looks like the chip of its state (the same
 * light color, height and corners)
 */
import { computed } from 'vue';
import ComponentsUtils from './components.utils.js';

/**
 * props
 */
const props = defineProps({
  percentage: { type: Number, default: 0 },
  state: { type: String, default: null },
});

const color = computed(() => ComponentsUtils.getJobStateColor(props.state));

/**
 * a whole number, rounded down: 100 only when it is done (99.96 -> 99)
 */
const shownPercentage = computed(() => Math.floor(props.percentage));
</script>

<style scoped>
/* the same width for a job and for its inner jobs */
.job-progress {
  width: 70px;
  border-radius: 4px;
}
/* the light color of a chip */
.job-progress :deep(.v-progress-linear__determinate) {
  opacity: var(--v-activated-opacity);
}
</style>
